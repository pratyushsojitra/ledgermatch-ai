import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import type {
  IngestInvoiceInput,
  InvoiceDetailDto,
  InvoiceSummaryDto,
  PoCsvRow,
  PoSummaryDto,
  ReceiptCsvRow,
  ReconciliationRepositoryPort,
  VendorSummaryDto,
} from '@ledgermatch/application';
import {
  asCurrencyCode,
  DEFAULT_MVP_POLICY,
  evaluateThreeWayMatch,
  Money,
  multiplyMicroByMinor,
  parseDecimalMicro,
  type InvoiceLineInput,
  type PoLineInput,
} from '@ledgermatch/domain';

export class OptimisticLockConflictError extends Error {
  readonly statusCode = 409;
  constructor() {
    super('STALE_ROW_VERSION');
    this.name = 'OptimisticLockConflictError';
  }
}

export class ForbiddenError extends Error {
  readonly statusCode = 403;
  constructor(message: string) {
    super(message);
    this.name = 'ForbiddenError';
  }
}

function normalizeName(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}

function buildDisputeDraft(
  vendorName: string | null,
  invoiceNumber: string | null,
  poNumbers: string[],
  exceptions: Array<{ exceptionCode: string; severity: string }>,
): string | null {
  if (exceptions.length === 0) return null;
  const codes = exceptions.map((e) => e.exceptionCode).join(', ');
  const poLabel = poNumbers[0] ?? 'N/A';
  return [
    `Subject: Discrepancy on Invoice ${invoiceNumber ?? 'N/A'} (PO ${poLabel})`,
    ``,
    `Hi ${vendorName ?? 'Accounts Receivable'} Team,`,
    ``,
    `During our 3-way AP reconciliation for Invoice ${invoiceNumber ?? 'N/A'} against Purchase Order ${poLabel}, our system flagged the following discrepancy: ${codes}.`,
    ``,
    `Could you please review the billed quantities/unit prices and send a corrected invoice or credit note?`,
    ``,
    `Thank you,`,
    `Accounts Payable Team`,
  ].join('\n');
}

export class PostgresReconciliationRepository implements ReconciliationRepositoryPort {
  constructor(private readonly pool: pg.Pool) {}

  async getCurrencyExponents(): Promise<Map<string, number>> {
    const res = await this.pool.query<{ code: string; minor_exponent: number }>(
      `SELECT code, minor_exponent FROM iso_currencies WHERE active = true`,
    );
    return new Map(res.rows.map((r) => [r.code.toUpperCase(), Number(r.minor_exponent)]));
  }

  private async runInUserTxn<T>(
    tenantId: string,
    membershipId: string,
    fn: (client: pg.PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
      await client.query(`SELECT set_config('app.current_membership_id', $1, true)`, [membershipId]);
      await client.query(`SELECT set_config('app.actor_scope', 'user', true)`);
      const res = await fn(client);
      await client.query('COMMIT');
      return res;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  private async upsertVendor(
    client: pg.PoolClient,
    tenantId: string,
    clientId: string,
    vendorName: string,
    currency: string,
  ): Promise<string> {
    const norm = normalizeName(vendorName);
    const existing = await client.query(
      `SELECT id FROM vendors WHERE tenant_id = $1 AND client_id = $2 AND normalized_name = $3 LIMIT 1`,
      [tenantId, clientId, norm],
    );
    if (existing.rows[0]) {
      return (existing.rows[0] as { id: string }).id;
    }
    const vendorId = randomUUID();
    await client.query(
      `INSERT INTO vendors (id, tenant_id, client_id, name, normalized_name, currency)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [vendorId, tenantId, clientId, vendorName.trim(), norm, currency.toUpperCase()],
    );
    return vendorId;
  }

  async importPurchaseOrders(
    tenantId: string,
    membershipId: string,
    clientId: string,
    rows: readonly PoCsvRow[],
  ): Promise<{ importJobId: string; processedRows: number }> {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      const importJobId = randomUUID();
      await client.query(
        `INSERT INTO import_jobs (id, tenant_id, client_id, import_type, status, total_rows)
         VALUES ($1, $2, $3, 'purchase_orders', 'processing', $4)`,
        [importJobId, tenantId, clientId, rows.length],
      );

      for (const row of rows) {
        const vendorId = await this.upsertVendor(
          client,
          tenantId,
          clientId,
          row.vendorName,
          row.currency,
        );
        const poExisting = await client.query(
          `SELECT id FROM purchase_orders WHERE tenant_id = $1 AND client_id = $2 AND po_number = $3 AND vendor_id = $4 LIMIT 1`,
          [tenantId, clientId, row.poNumber.trim(), vendorId],
        );
        let poId: string;
        if (poExisting.rows[0]) {
          poId = (poExisting.rows[0] as { id: string }).id;
        } else {
          poId = randomUUID();
          await client.query(
            `INSERT INTO purchase_orders (id, tenant_id, client_id, vendor_id, po_number, currency, status, source_kind)
             VALUES ($1, $2, $3, $4, $5, $6, 'open', 'csv_import')`,
            [poId, tenantId, clientId, vendorId, row.poNumber.trim(), row.currency.toUpperCase()],
          );
        }

        const unitPriceMinor = BigInt(row.unitPriceMinor);
        const lineTotal = multiplyMicroByMinor(parseDecimalMicro(row.orderedQty), unitPriceMinor);
        await client.query(
          `INSERT INTO po_line_items
             (tenant_id, client_id, purchase_order_id, line_no, item_code, description, normalized_description, ordered_qty, uom, unit_price_minor, line_total_minor)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (tenant_id, purchase_order_id, line_no)
           DO UPDATE SET
             item_code = EXCLUDED.item_code,
             description = EXCLUDED.description,
             ordered_qty = EXCLUDED.ordered_qty,
             uom = EXCLUDED.uom,
             unit_price_minor = EXCLUDED.unit_price_minor,
             line_total_minor = EXCLUDED.line_total_minor`,
          [
            tenantId,
            clientId,
            poId,
            row.lineNo,
            row.itemCode,
            row.description,
            normalizeName(row.description),
            row.orderedQty,
            row.uom.trim(),
            unitPriceMinor.toString(),
            lineTotal.toString(),
          ],
        );
      }

      await client.query(
        `UPDATE import_jobs SET status = 'completed', processed_rows = $1 WHERE id = $2`,
        [rows.length, importJobId],
      );
      return { importJobId, processedRows: rows.length };
    });
  }

  async importReceipts(
    tenantId: string,
    membershipId: string,
    clientId: string,
    rows: readonly ReceiptCsvRow[],
  ): Promise<{ importJobId: string; processedRows: number; errorRows: number }> {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      const importJobId = randomUUID();
      await client.query(
        `INSERT INTO import_jobs (id, tenant_id, client_id, import_type, status, total_rows)
         VALUES ($1, $2, $3, 'receipts', 'processing', $4)`,
        [importJobId, tenantId, clientId, rows.length],
      );

      let processed = 0;
      let errors = 0;
      const errList: Array<{ receiptNumber: string; error: string }> = [];

      for (const row of rows) {
        const poLineRes = await client.query(
          `SELECT po.id AS po_id, pli.id AS po_line_id
           FROM purchase_orders po
           JOIN vendors v ON v.id = po.vendor_id AND v.tenant_id = po.tenant_id
           JOIN po_line_items pli ON pli.purchase_order_id = po.id AND pli.tenant_id = po.tenant_id
           WHERE po.tenant_id = $1 AND po.client_id = $2 AND po.po_number = $3
             AND v.normalized_name = $4 AND pli.line_no = $5
           LIMIT 1`,
          [tenantId, clientId, row.poNumber.trim(), normalizeName(row.vendorName), row.lineNo],
        );

        const match = poLineRes.rows[0] as { po_id: string; po_line_id: string } | undefined;
        if (!match) {
          errors += 1;
          errList.push({
            receiptNumber: row.receiptNumber,
            error: `PO ${row.poNumber} line ${row.lineNo} not found`,
          });
          continue;
        }

        const grnExisting = await client.query(
          `SELECT id FROM goods_receipts WHERE tenant_id = $1 AND client_id = $2 AND receipt_number = $3 LIMIT 1`,
          [tenantId, clientId, row.receiptNumber.trim()],
        );
        let grnId: string;
        if (grnExisting.rows[0]) {
          grnId = (grnExisting.rows[0] as { id: string }).id;
        } else {
          grnId = randomUUID();
          await client.query(
            `INSERT INTO goods_receipts (id, tenant_id, client_id, purchase_order_id, receipt_number, received_at, status)
             VALUES ($1, $2, $3, $4, $5, now(), 'posted')`,
            [grnId, tenantId, clientId, match.po_id, row.receiptNumber.trim()],
          );
        }

        await client.query(
          `INSERT INTO goods_receipt_line_items
             (tenant_id, client_id, goods_receipt_id, po_line_item_id, received_qty, accepted_qty, uom)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            tenantId,
            clientId,
            grnId,
            match.po_line_id,
            row.receivedQty,
            row.acceptedQty,
            row.uom.trim(),
          ],
        );
        processed += 1;
      }

      await client.query(
        `INSERT INTO jobs (tenant_id, kind, payload, priority)
         SELECT i.tenant_id, 'reconcile_invoice',
                jsonb_build_object(
                  'tenantId', i.tenant_id,
                  'clientId', i.client_id,
                  'documentId', i.document_id,
                  'invoiceId', i.id,
                  'objectKey', d.object_key,
                  'sha256Hex', encode(d.content_sha256, 'hex')
                ),
                80
         FROM invoices i
         JOIN documents d ON d.id = i.document_id
         WHERE i.tenant_id = $1 AND i.client_id = $2 AND i.status = 'waiting_for_receipt'`,
        [tenantId, clientId],
      );

      await client.query(
        `UPDATE import_jobs SET status = $1, processed_rows = $2, error_rows = $3, errors_jsonb = $4::jsonb WHERE id = $5`,
        [
          errors > 0 ? 'completed_with_errors' : 'completed',
          processed,
          errors,
          JSON.stringify(errList),
          importJobId,
        ],
      );
      return { importJobId, processedRows: processed, errorRows: errors };
    });
  }

  async ingestAndReconcileInvoice(
    tenantId: string,
    membershipId: string,
    clientId: string,
    input: IngestInvoiceInput,
  ) {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      const shaBuf = Buffer.from(input.sha256Hex, 'hex');
      const dupDocRes = await client.query(
        `SELECT id FROM documents WHERE tenant_id = $1 AND client_id = $2 AND content_sha256 = $3 ORDER BY received_at DESC LIMIT 1`,
        [tenantId, clientId, shaBuf],
      );
      const duplicateOfDocumentId = (dupDocRes.rows[0] as { id: string } | undefined)?.id ?? null;

      const docId = randomUUID();
      await client.query(
        `INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, duplicate_of_document_id, ingestion_state)
         VALUES ($1, $2, $3, 'upload', $4, 'application/pdf', $5, $6, $7, $8, 'extracted')`,
        [
          docId,
          tenantId,
          clientId,
          input.filename,
          Math.max(1, input.byteSize),
          shaBuf,
          `tenants/${tenantId}/clients/${clientId}/${docId}.pdf`,
          duplicateOfDocumentId,
        ],
      );

      const vendorId = await this.upsertVendor(
        client,
        tenantId,
        clientId,
        input.vendorName,
        input.currency,
      );

      const poLinesMap = new Map<string, PoLineInput>();
      const matchedPoLineByLineNo = new Map<number, string>();

      if (input.poNumber) {
        const poRes = await client.query(
          `SELECT pli.id AS po_line_id, po.po_number, po.currency, pli.uom, pli.unit_price_minor, pli.ordered_qty, pli.line_no,
                  COALESCE((SELECT SUM(grli.accepted_qty) FROM goods_receipt_line_items grli WHERE grli.po_line_item_id = pli.id AND grli.tenant_id = pli.tenant_id), 0) AS accepted_qty,
                  COALESCE((SELECT SUM(ili.quantity) FROM invoice_line_items ili JOIN invoices inv ON inv.id = ili.invoice_id WHERE ili.po_line_item_id = pli.id AND inv.tenant_id = pli.tenant_id AND inv.status IN ('approved', 'ready_to_approve', 'synced')), 0) AS prior_billed_qty
           FROM purchase_orders po
           JOIN po_line_items pli ON pli.purchase_order_id = po.id AND pli.tenant_id = po.tenant_id
           WHERE po.tenant_id = $1 AND po.client_id = $2 AND po.po_number = $3
           FOR UPDATE OF pli`,
          [tenantId, clientId, input.poNumber.trim()],
        );

        for (const r of poRes.rows as Array<{
          po_line_id: string;
          po_number: string;
          currency: string;
          uom: string;
          unit_price_minor: string;
          ordered_qty: string;
          line_no: number;
          accepted_qty: string;
          prior_billed_qty: string;
        }>) {
          const cur = asCurrencyCode(r.currency);
          poLinesMap.set(r.po_line_id, {
            poLineId: r.po_line_id,
            poNumber: r.po_number,
            currency: cur,
            uom: r.uom,
            unitPriceMinor: Money.of(BigInt(r.unit_price_minor), cur),
            orderedQtyDecimal: String(r.ordered_qty),
            acceptedReceiptQtyDecimal: String(r.accepted_qty),
            priorBilledQtyDecimal: String(r.prior_billed_qty ?? '0'),
          });
          matchedPoLineByLineNo.set(r.line_no, r.po_line_id);
        }
      }

      const polRes = await client.query(
        `SELECT price_tolerance_bps, qty_tolerance_bps, amount_tolerance_minor,
                allow_shipping_without_po, max_shipping_pct_of_subtotal, tax_rate_bps
         FROM reconciliation_policies
         WHERE tenant_id = $1 AND (client_id = $2 OR client_id IS NULL)
         ORDER BY client_id NULLS LAST LIMIT 1`,
        [tenantId, clientId],
      );
      const pRow = polRes.rows[0] as Record<string, unknown> | undefined;
      const uomRes = await client.query<{ alias: string; canonical_uom: string }>(
        `SELECT alias, canonical_uom FROM uom_aliases WHERE tenant_id = $1`,
        [tenantId],
      );
      const uomAliases = new Map(uomRes.rows.map((u) => [u.alias.toLowerCase(), u.canonical_uom]));
      const tenantRes = await client.query<{ auto_approve_matched: boolean }>(
        `SELECT auto_approve_matched FROM tenants WHERE id = $1`,
        [tenantId],
      );
      const autoApproveMatched = Boolean(tenantRes.rows[0]?.auto_approve_matched);

      const invCurrency = asCurrencyCode(input.currency);
      const domainLines: InvoiceLineInput[] = input.lines.map((l) => ({
        lineNo: l.lineNo,
        itemCode: l.itemCode,
        description: l.description,
        quantityDecimal: l.quantity,
        uom: l.uom,
        unitPriceMinor: Money.of(BigInt(l.unitPriceMinor), invCurrency),
        lineTotalMinor: Money.of(BigInt(l.lineTotalMinor), invCurrency),
        poLineId: matchedPoLineByLineNo.get(l.lineNo) ?? null,
        evidencePage: l.evidencePage,
      }));

      const decision = evaluateThreeWayMatch(
        {
          currency: invCurrency,
          subtotalMinor: Money.of(BigInt(input.subtotalMinor), invCurrency),
          discountMinor: Money.of(BigInt(input.discountMinor), invCurrency),
          shippingMinor: Money.of(BigInt(input.shippingMinor), invCurrency),
          taxMinor: Money.of(BigInt(input.taxMinor), invCurrency),
          totalMinor: Money.of(BigInt(input.totalMinor), invCurrency),
        },
        domainLines,
        poLinesMap,
        pRow
          ? {
              maxPriceVarianceBps: Number(pRow['max_price_variance_bps'] ?? DEFAULT_MVP_POLICY.maxPriceVarianceBps),
              maxRoundingDeltaMinor: BigInt(
                Number(pRow['max_rounding_delta_minor'] ?? DEFAULT_MVP_POLICY.maxRoundingDeltaMinor),
              ),
              allowOverbillQty: Boolean(pRow['allow_overbill_qty'] ?? DEFAULT_MVP_POLICY.allowOverbillQty),
              allowShippingWithoutPo: Boolean(
                pRow['allow_shipping_without_po'] ?? DEFAULT_MVP_POLICY.allowShippingWithoutPo,
              ),
              maxShippingPctOfSubtotalBps: Number(
                pRow['max_shipping_pct_of_subtotal'] ?? DEFAULT_MVP_POLICY.maxShippingPctOfSubtotalBps,
              ),
              taxMode:
                (pRow['tax_mode'] as 'none' | 'any' | 'rate' | undefined) ??
                DEFAULT_MVP_POLICY.taxMode ??
                'any',
              ...(pRow['expected_tax_rate_bps'] != null
                ? { expectedTaxRateBps: Number(pRow['expected_tax_rate_bps']) }
                : {}),
              taxToleranceMinor: BigInt(
                Number(pRow['tax_tolerance_minor'] ?? DEFAULT_MVP_POLICY.taxToleranceMinor),
              ),
              uomAliases,
            }
          : { ...DEFAULT_MVP_POLICY, uomAliases },
      );

      const matchStatus =
        decision.kind === 'matched'
          ? 'matched'
          : decision.kind === 'waiting_for_receipt'
            ? 'waiting_for_receipt'
            : 'exception';
      const invStatus =
        decision.kind === 'matched'
          ? autoApproveMatched
            ? 'approved'
            : 'ready_to_approve'
          : decision.kind === 'waiting_for_receipt'
            ? 'waiting_for_receipt'
            : 'needs_review';

      const invoiceId = randomUUID();
      const fingerprint = createHash('sha256')
        .update(`${vendorId}|${input.invoiceNumber}|${input.invoiceDate}|${input.totalMinor}|${input.currency}`)
        .digest();

      await client.query(
        `INSERT INTO invoices
           (id, tenant_id, client_id, document_id, vendor_id, invoice_number, invoice_date, currency,
            subtotal_minor, discount_minor, shipping_minor, tax_minor, total_minor, po_number_candidates,
            status, match_status, canonical_fingerprint, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
        [
          invoiceId,
          tenantId,
          clientId,
          docId,
          vendorId,
          input.invoiceNumber,
          input.invoiceDate,
          invCurrency,
          input.subtotalMinor,
          input.discountMinor,
          input.shippingMinor,
          input.taxMinor,
          input.totalMinor,
          input.poNumber ? [input.poNumber] : [],
          invStatus,
          matchStatus,
          fingerprint,
          input.createdBy ?? null,
        ],
      );

      for (const l of input.lines) {
        await client.query(
          `INSERT INTO invoice_line_items
             (tenant_id, client_id, invoice_id, line_no, po_line_item_id, description, normalized_description, item_code, quantity, uom, unit_price_minor, line_total_minor, evidence_page)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            tenantId,
            clientId,
            invoiceId,
            l.lineNo,
            matchedPoLineByLineNo.get(l.lineNo) ?? null,
            l.description,
            normalizeName(l.description),
            l.itemCode,
            l.quantity,
            l.uom,
            l.unitPriceMinor,
            l.lineTotalMinor,
            l.evidencePage,
          ],
        );
      }

      if (decision.kind === 'exception') {
        for (const code of decision.reasons) {
          await client.query(
            `INSERT INTO reconciliation_exceptions
               (tenant_id, client_id, invoice_id, exception_code, severity, status)
             VALUES ($1, $2, $3, $4, $5, 'open')`,
            [tenantId, clientId, invoiceId, code, decision.severity],
          );
        }
      } else if (decision.kind === 'waiting_for_receipt') {
        await client.query(
          `INSERT INTO reconciliation_exceptions
             (tenant_id, client_id, invoice_id, exception_code, severity, status)
           VALUES ($1, $2, $3, 'WAITING_FOR_RECEIPT', 'warning', 'open')`,
          [tenantId, clientId, invoiceId],
        );
      }

      if (duplicateOfDocumentId) {
        await client.query(
          `INSERT INTO reconciliation_exceptions
             (tenant_id, client_id, invoice_id, exception_code, severity, status)
           VALUES ($1, $2, $3, 'DUPLICATE_EXACT_SHA256', 'critical', 'open')`,
          [tenantId, clientId, invoiceId],
        );
      }

      const auditHash = createHash('sha256')
        .update(`${invoiceId}|reconciled|${matchStatus}`)
        .digest();
      await client.query(
        `INSERT INTO reconciliation_audit_logs
           (tenant_id, client_id, actor_type, actor_id, aggregate_type, aggregate_id, action, after_state, event_hash)
         VALUES ($1, $2, 'system', 'three_way_matcher', 'invoice', $3, 'invoice_reconciled', $4::jsonb, $5)`,
        [tenantId, clientId, invoiceId, JSON.stringify({ matchStatus, decision }), auditHash],
      );

      return { invoiceId, decision, duplicateOfDocumentId };
    });
  }

  async listInvoices(
    tenantId: string,
    membershipId: string,
    clientId: string,
  ): Promise<InvoiceSummaryDto[]> {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      const res = await client.query(
        `SELECT i.id, i.invoice_number, v.name AS vendor_name, i.currency, i.total_minor,
                i.status, i.match_status, i.row_version, i.created_at
         FROM invoices i
         LEFT JOIN vendors v ON v.id = i.vendor_id AND v.tenant_id = i.tenant_id
         WHERE i.tenant_id = $1 AND i.client_id = $2
         ORDER BY i.created_at DESC
         LIMIT 50`,
        [tenantId, clientId],
      );
      return res.rows.map((r) => ({
        id: r.id as string,
        invoiceNumber: r.invoice_number as string | null,
        vendorName: r.vendor_name as string | null,
        currency: r.currency as string | null,
        totalMinor: r.total_minor !== null ? Number(r.total_minor) : null,
        status: r.status as string,
        matchStatus: r.match_status as string,
        rowVersion: Number(r.row_version),
        createdAt: new Date(r.created_at as string).toISOString(),
      }));
    });
  }

  async listPurchaseOrders(
    tenantId: string,
    membershipId: string,
    clientId: string,
  ): Promise<PoSummaryDto[]> {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      const res = await client.query(
        `SELECT po.id, po.po_number, v.name AS vendor_name, po.currency, po.status,
                COUNT(pli.id)::int AS line_count,
                COALESCE(SUM(pli.line_total_minor), 0)::bigint AS total_minor,
                COALESCE(SUM((SELECT SUM(grli.accepted_qty) FROM goods_receipt_line_items grli WHERE grli.po_line_item_id = pli.id AND grli.tenant_id = pli.tenant_id)), 0) AS accepted_qty_sum
         FROM purchase_orders po
         JOIN vendors v ON v.id = po.vendor_id AND v.tenant_id = po.tenant_id
         LEFT JOIN po_line_items pli ON pli.purchase_order_id = po.id AND pli.tenant_id = po.tenant_id
         WHERE po.tenant_id = $1 AND po.client_id = $2
         GROUP BY po.id, v.name
         ORDER BY po.created_at DESC
         LIMIT 50`,
        [tenantId, clientId],
      );
      return res.rows.map((r) => ({
        id: r.id as string,
        poNumber: r.po_number as string,
        vendorName: r.vendor_name as string,
        currency: r.currency as string,
        status: r.status as string,
        lineCount: Number(r.line_count),
        totalMinor: Number(r.total_minor),
        acceptedQtySum: String(r.accepted_qty_sum),
      }));
    });
  }

  async listVendors(
    tenantId: string,
    membershipId: string,
    clientId: string,
  ): Promise<VendorSummaryDto[]> {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      const res = await client.query(
        `SELECT id, name, currency, status, created_at
         FROM vendors
         WHERE tenant_id = $1 AND client_id = $2
         ORDER BY created_at DESC
         LIMIT 50`,
        [tenantId, clientId],
      );
      return res.rows.map((r) => ({
        id: r.id as string,
        name: r.name as string,
        currency: r.currency as string | null,
        status: r.status as string,
        createdAt: new Date(r.created_at as string).toISOString(),
      }));
    });
  }

  async getInvoiceDetail(
    tenantId: string,
    membershipId: string,
    invoiceId: string,
  ): Promise<InvoiceDetailDto | null> {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      const invRes = await client.query(
        `SELECT i.id, i.invoice_number, v.name AS vendor_name, i.currency, i.total_minor,
                i.status, i.match_status, i.row_version, i.created_at, i.po_number_candidates
         FROM invoices i
         LEFT JOIN vendors v ON v.id = i.vendor_id AND v.tenant_id = i.tenant_id
         WHERE i.tenant_id = $1 AND i.id = $2
         LIMIT 1`,
        [tenantId, invoiceId],
      );
      const inv = invRes.rows[0];
      if (!inv) return null;

      const linesRes = await client.query(
        `SELECT id, line_no, item_code, description, quantity, uom, unit_price_minor, line_total_minor, evidence_page
         FROM invoice_line_items WHERE tenant_id = $1 AND invoice_id = $2 ORDER BY line_no ASC`,
        [tenantId, invoiceId],
      );
      const excRes = await client.query(
        `SELECT id, exception_code, severity, status, expected_value, actual_value
         FROM reconciliation_exceptions WHERE tenant_id = $1 AND invoice_id = $2 ORDER BY created_at ASC`,
        [tenantId, invoiceId],
      );
      const auditRes = await client.query(
        `SELECT id, action, actor_type, reason, occurred_at
         FROM reconciliation_audit_logs WHERE tenant_id = $1 AND aggregate_id = $2 ORDER BY occurred_at DESC`,
        [tenantId, invoiceId],
      );

      const exceptions = excRes.rows.map((e) => ({
        id: e.id as string,
        exceptionCode: e.exception_code as string,
        severity: e.severity as string,
        status: e.status as string,
        expectedValue: e.expected_value,
        actualValue: e.actual_value,
      }));
      const poNumberCandidates = (inv.po_number_candidates as string[]) ?? [];

      return {
        id: inv.id as string,
        invoiceNumber: inv.invoice_number as string | null,
        vendorName: inv.vendor_name as string | null,
        currency: inv.currency as string | null,
        totalMinor: inv.total_minor !== null ? Number(inv.total_minor) : null,
        status: inv.status as string,
        matchStatus: inv.match_status as string,
        rowVersion: Number(inv.row_version),
        createdAt: new Date(inv.created_at as string).toISOString(),
        poNumberCandidates,
        lines: linesRes.rows.map((l) => ({
          id: l.id as string,
          lineNo: Number(l.line_no),
          itemCode: l.item_code as string | null,
          description: l.description as string,
          quantity: l.quantity !== null ? String(l.quantity) : null,
          uom: l.uom as string | null,
          unitPriceMinor: l.unit_price_minor !== null ? Number(l.unit_price_minor) : null,
          lineTotalMinor: l.line_total_minor !== null ? Number(l.line_total_minor) : null,
          evidencePage: l.evidence_page !== null ? Number(l.evidence_page) : null,
        })),
        exceptions,
        auditLogs: auditRes.rows.map((a) => ({
          id: Number(a.id),
          action: a.action as string,
          actorType: a.actor_type as string,
          reason: a.reason as string | null,
          occurredAt: new Date(a.occurred_at as string).toISOString(),
        })),
        disputeEmailDraft: buildDisputeDraft(
          inv.vendor_name as string | null,
          inv.invoice_number as string | null,
          poNumberCandidates,
          exceptions,
        ),
      };
    });
  }

  async applyInvoiceDecision(
    tenantId: string,
    membershipId: string,
    userId: string,
    invoiceId: string,
    input: {
      decision: 'approve' | 'override' | 'reject' | 'hold';
      reason?: string;
      expectedVersion: number;
    },
  ) {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      if (input.decision === 'approve' || input.decision === 'override') {
        const mcRes = await client.query(
          `SELECT t.require_second_approver, i.created_by
           FROM invoices i
           JOIN tenants t ON t.id = i.tenant_id
           WHERE i.tenant_id = $1 AND i.id = $2`,
          [tenantId, invoiceId],
        );
        const mc = mcRes.rows[0] as { require_second_approver?: boolean; created_by?: string | null } | undefined;
        if (mc?.require_second_approver && mc.created_by && mc.created_by === userId) {
          throw new ForbiddenError('MAKER_CHECKER_VIOLATION');
        }
      }

      const nextStatus =
        input.decision === 'approve' || input.decision === 'override'
          ? 'approved'
          : input.decision === 'reject'
            ? 'rejected'
            : 'on_hold';

      const updateRes = await client.query(
        `UPDATE invoices
         SET status = $1,
             match_status = CASE WHEN $2 = 'override' THEN 'approved_override'::match_status ELSE match_status END,
             row_version = row_version + 1
         WHERE tenant_id = $3 AND id = $4 AND row_version = $5
         RETURNING id, client_id, status, row_version`,
        [nextStatus, input.decision, tenantId, invoiceId, input.expectedVersion],
      );

      const updated = updateRes.rows[0] as
        | { id: string; client_id: string; status: string; row_version: number }
        | undefined;
      if (!updated) {
        throw new OptimisticLockConflictError();
      }

      if (input.decision === 'approve' || input.decision === 'override') {
        await client.query(
          `UPDATE reconciliation_exceptions
           SET status = 'resolved', resolution_code = $1, resolution_reason = $2, resolved_at = now(), row_version = row_version + 1
           WHERE tenant_id = $3 AND invoice_id = $4 AND status IN ('open','assigned','in_review')`,
          [input.decision.toUpperCase(), input.reason ?? 'Approved by reviewer', tenantId, invoiceId],
        );
      }

      const auditHash = createHash('sha256')
        .update(`${invoiceId}|${input.decision}|${updated.row_version}`)
        .digest();
      await client.query(
        `INSERT INTO reconciliation_audit_logs
           (tenant_id, client_id, actor_type, actor_id, aggregate_type, aggregate_id, action, reason, after_state, event_hash)
         VALUES ($1, $2, 'user', $3, 'invoice', $4, $5, $6, $7::jsonb, $8)`,
        [
          tenantId,
          updated.client_id,
          userId,
          invoiceId,
          `invoice_${input.decision}`,
          input.reason ?? null,
          JSON.stringify({ status: updated.status, rowVersion: updated.row_version }),
          auditHash,
        ],
      );

      return {
        invoiceId: updated.id,
        status: updated.status,
        rowVersion: Number(updated.row_version),
      };
    });
  }

  async queueInvoiceDocument(
    tenantId: string,
    membershipId: string,
    clientId: string,
    input: {
      documentId: string;
      filename: string;
      sha256Hex: string;
      byteSize: number;
      objectKey: string;
      sourceKind?: 'upload' | 'email';
      createdBy?: string | null;
    },
  ): Promise<{ documentId: string; invoiceId: string; status: 'queued' }> {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      const shaBuf = Buffer.from(input.sha256Hex, 'hex');
      const dupDocRes = await client.query(
        `SELECT id FROM documents WHERE tenant_id = $1 AND client_id = $2 AND content_sha256 = $3 ORDER BY received_at DESC LIMIT 1`,
        [tenantId, clientId, shaBuf],
      );
      const duplicateOfDocumentId = (dupDocRes.rows[0] as { id: string } | undefined)?.id ?? null;

      await client.query(
        `INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, duplicate_of_document_id, ingestion_state)
         VALUES ($1, $2, $3, $4, $5, 'application/pdf', $6, $7, $8, $9, 'queued')`,
        [
          input.documentId,
          tenantId,
          clientId,
          input.sourceKind ?? 'upload',
          input.filename,
          Math.max(1, input.byteSize),
          shaBuf,
          input.objectKey,
          duplicateOfDocumentId,
        ],
      );

      const invoiceId = randomUUID();
      await client.query(
        `INSERT INTO invoices (id, tenant_id, client_id, document_id, status, match_status, created_by)
         VALUES ($1, $2, $3, $4, 'queued', 'not_started', $5)`,
        [invoiceId, tenantId, clientId, input.documentId, input.createdBy ?? null],
      );

      return { documentId: input.documentId, invoiceId, status: 'queued' as const };
    });
  }

  async getInvoicePdfInfo(
    tenantId: string,
    membershipId: string,
    invoiceId: string,
  ): Promise<{ objectKey: string; filename: string } | null> {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      const res = await client.query<{ object_key: string; original_filename: string }>(
        `SELECT d.object_key, d.original_filename
         FROM invoices i
         JOIN documents d ON d.id = i.document_id AND d.tenant_id = i.tenant_id
         WHERE i.tenant_id = $1 AND i.id = $2
         LIMIT 1`,
        [tenantId, invoiceId],
      );
      const r = res.rows[0];
      return r ? { objectKey: r.object_key, filename: r.original_filename } : null;
    });
  }

  async createClient(
    tenantId: string,
    membershipId: string,
    input: { legalName: string; displayName: string; defaultCurrency: string },
  ) {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      const entRes = await client.query<{ max_clients: number; cnt: string }>(
        `SELECT COALESCE(pe.max_clients, 2) AS max_clients,
                (SELECT count(*)::text FROM clients WHERE tenant_id = $1 AND archived_at IS NULL) AS cnt
         FROM tenants t
         LEFT JOIN plan_entitlements pe ON pe.plan_code = t.plan_code
         WHERE t.id = $1`,
        [tenantId],
      );
      const row = entRes.rows[0];
      if (row && Number(row.cnt) >= Number(row.max_clients)) {
        const err = new Error('CLIENT_LIMIT_REACHED') as Error & { statusCode?: number };
        err.statusCode = 402;
        throw err;
      }
      const id = randomUUID();
      const slug = `${input.displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${randomUUID().slice(0, 6)}`;
      const alias = `ap-${slug}@ingest.ledgermatch.app`;
      const secretHash = createHash('sha256').update(randomUUID()).digest();
      await client.query(
        `INSERT INTO clients (id, tenant_id, legal_name, display_name, default_currency, ingestion_alias, ingestion_secret_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, tenantId, input.legalName, input.displayName, input.defaultCurrency.toUpperCase(), alias, secretHash],
      );
      return { id, display_name: input.displayName, ingestion_alias: alias, default_currency: input.defaultCurrency.toUpperCase() };
    });
  }

  async getPolicies(tenantId: string, membershipId: string, clientId?: string) {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      const polRes = await client.query(
        `SELECT id, client_id, price_tolerance_bps, qty_tolerance_bps, amount_tolerance_minor,
                allow_shipping_without_po, max_shipping_pct_of_subtotal, tax_rate_bps
         FROM reconciliation_policies
         WHERE tenant_id = $1 AND ($2::uuid IS NULL OR client_id = $2 OR client_id IS NULL)
         ORDER BY client_id NULLS LAST LIMIT 1`,
        [tenantId, clientId ?? null],
      );
      const uomRes = await client.query(
        `SELECT id, alias, canonical_uom FROM uom_aliases WHERE tenant_id = $1 ORDER BY alias ASC`,
        [tenantId],
      );
      return { policy: polRes.rows[0] ?? null, uomAliases: uomRes.rows };
    });
  }

  async updatePolicies(
    tenantId: string,
    membershipId: string,
    input: {
      clientId?: string | null;
      priceToleranceBps: number;
      qtyToleranceBps: number;
      amountToleranceMinor: number;
      allowShippingWithoutPo: boolean;
      maxShippingPctOfSubtotal: number;
      taxRateBps?: number | null;
      uomAliases?: Array<{ alias: string; canonicalUom: string }>;
    },
  ) {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      await client.query(
        `DELETE FROM reconciliation_policies WHERE tenant_id = $1 AND client_id IS NOT DISTINCT FROM $2`,
        [tenantId, input.clientId ?? null],
      );
      await client.query(
        `INSERT INTO reconciliation_policies
           (tenant_id, client_id, price_tolerance_bps, qty_tolerance_bps, amount_tolerance_minor,
            allow_shipping_without_po, max_shipping_pct_of_subtotal, tax_rate_bps)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          tenantId,
          input.clientId ?? null,
          input.priceToleranceBps,
          input.qtyToleranceBps,
          input.amountToleranceMinor,
          input.allowShippingWithoutPo,
          input.maxShippingPctOfSubtotal,
          input.taxRateBps ?? null,
        ],
      );
      if (input.uomAliases) {
        for (const u of input.uomAliases) {
          await client.query(
            `INSERT INTO uom_aliases (tenant_id, alias, canonical_uom)
             VALUES ($1, $2, $3)
             ON CONFLICT (tenant_id, alias) DO UPDATE SET canonical_uom = EXCLUDED.canonical_uom`,
            [tenantId, u.alias.toLowerCase().trim(), u.canonicalUom.trim()],
          );
        }
      }
      return { ok: true };
    });
  }

  async updateInvoiceLines(
    tenantId: string,
    membershipId: string,
    userId: string,
    invoiceId: string,
    lines: Array<{ id: string; quantity: string; unitPriceMinor: number; lineTotalMinor: number; uom?: string }>,
  ) {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      const invRes = await client.query<{ client_id: string }>(
        `SELECT client_id FROM invoices WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
        [tenantId, invoiceId],
      );
      const clientId = invRes.rows[0]?.client_id;
      if (!clientId) throw new Error('INVOICE_NOT_FOUND');

      for (const l of lines) {
        await client.query(
          `UPDATE invoice_line_items
           SET quantity = $1, unit_price_minor = $2, line_total_minor = $3, uom = COALESCE($4, uom)
           WHERE tenant_id = $5 AND invoice_id = $6 AND id = $7`,
          [l.quantity, l.unitPriceMinor, l.lineTotalMinor, l.uom ?? null, tenantId, invoiceId, l.id],
        );
      }

      const auditHash = createHash('sha256').update(`${invoiceId}|lines_edited|${Date.now()}`).digest();
      await client.query(
        `INSERT INTO reconciliation_audit_logs
           (tenant_id, client_id, actor_type, actor_id, aggregate_type, aggregate_id, action, after_state, event_hash)
         VALUES ($1, $2, 'user', $3, 'invoice', $4, 'invoice_lines_edited', $5::jsonb, $6)`,
        [tenantId, clientId, userId, invoiceId, JSON.stringify({ lines }), auditHash],
      );
      return { updated: lines.length };
    });
  }

  async listTeamMembers(tenantId: string, membershipId: string) {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      const res = await client.query(
        `SELECT id, user_id, email::text, full_name, role::text, status, email_verified_at, created_at
         FROM tenant_memberships WHERE tenant_id = $1 ORDER BY created_at ASC`,
        [tenantId],
      );
      return res.rows;
    });
  }

  async updateTeamMember(
    tenantId: string,
    membershipId: string,
    targetMembershipId: string,
    input: { role?: string; status?: 'active' | 'disabled' },
  ) {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      await client.query(
        `UPDATE tenant_memberships
         SET role = COALESCE($3::member_role, role),
             status = COALESCE($4, status),
             updated_at = now()
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, targetMembershipId, input.role ?? null, input.status ?? null],
      );
      // Revoke sessions on role change or disable
      await client.query(
        `UPDATE sessions SET revoked_at = now() WHERE membership_id = $1 AND revoked_at IS NULL`,
        [targetMembershipId],
      );
      return { ok: true };
    });
  }

  async getInvoiceStatus(
    tenantId: string,
    membershipId: string,
    invoiceId: string,
  ): Promise<{ invoiceId: string; status: string; matchStatus: string; updatedAt: string } | null> {
    return this.runInUserTxn(tenantId, membershipId, async (client) => {
      const res = await client.query(
        `SELECT id, status, match_status, updated_at
         FROM invoices
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, invoiceId],
      );
      const r = res.rows[0] as { id: string; status: string; match_status: string; updated_at: string } | undefined;
      if (!r) return null;
      return {
        invoiceId: r.id,
        status: r.status,
        matchStatus: r.match_status,
        updatedAt: r.updated_at,
      };
    });
  }
}
