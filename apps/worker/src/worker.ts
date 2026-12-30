import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import type pg from 'pg';
import { loadConfig } from '@ledgermatch/config';
import { processQboSyncJob } from './qbo-sync.js';
import {
  validateExtractionCompleteness,
  type AiExtractorPort,
  type ExtractedInvoiceDto,
} from '@ledgermatch/application';
import {
  asCurrencyCode,
  computeCanonicalFingerprint,
  currencyExponent,
  DEFAULT_MVP_POLICY,
  evaluateThreeWayMatch,
  hasRegisteredCurrencies,
  Money,
  registerCurrencyExponents,
  type InvoiceHeaderInput,
  type InvoiceLineInput,
  type PoLineInput,
  type TolerancePolicy,
} from '@ledgermatch/domain';
import {
  createArtifactStore,
  createPgPool,
  detectInjectionInDto,
  detectPromptInjection,
  extractAndClassifyPdfInWorker,
  GeminiInvoiceExtractor,
  OpenAiInvoiceExtractor,
  PgJobQueue,
  rasterizePdfPageToJpegBase64,
  validateUploadBuffer,
  verifyExtractionGrounding,
  withWorkerTenant,
  type ArtifactStore,
  type ClaimedJob,
  type TenantDb,
} from '@ledgermatch/infrastructure';

export interface WorkerDeps {
  pool: pg.Pool;
  queue: PgJobQueue;
  artifacts: ArtifactStore;
  extractor: AiExtractorPort;
  rasterizePdfPage?: (pdfBuf: Buffer, pageNumber: number) => Promise<string>;
  visionOcrSecondPass?: (jpegBase64: string) => Promise<string>;
}

async function ensureCurrenciesLoaded(tx: TenantDb): Promise<void> {
  if (hasRegisteredCurrencies()) return;
  const res = await tx.query<{ code: string; minor_exponent: number }>(
    'SELECT code, minor_exponent FROM iso_currencies WHERE active = true',
  );
  if (res.rows.length > 0) {
    registerCurrencyExponents(
      res.rows.map((r) => ({ code: r.code, minorExponent: Number(r.minor_exponent) })),
    );
  }
}

async function loadTenantPolicyAndAliases(
  tx: TenantDb,
  tenantId: string,
  clientId: string,
): Promise<{
  policy: TolerancePolicy;
  autoApproveMatched: boolean;
}> {
  const tRes = await tx.query<{ auto_approve_matched: boolean }>(
    'SELECT auto_approve_matched FROM tenants WHERE id = $1',
    [tenantId],
  );
  const autoApproveMatched = tRes.rows[0]?.auto_approve_matched ?? false;

  const pRes = await tx.query<{
    max_price_variance_bps: number;
    max_rounding_delta_minor: string;
    allow_overbill_qty: boolean;
    allow_shipping_without_po: boolean;
    max_shipping_pct_of_subtotal: number;
    tax_mode: 'none' | 'any' | 'rate';
    expected_tax_rate_bps: number | null;
    tax_tolerance_minor: string;
  }>(
    `SELECT max_price_variance_bps, max_rounding_delta_minor::text, allow_overbill_qty,
            allow_shipping_without_po, max_shipping_pct_of_subtotal, tax_mode,
            expected_tax_rate_bps, tax_tolerance_minor::text
     FROM reconciliation_policies
     WHERE tenant_id = $1 AND (client_id = $2 OR client_id IS NULL)
     ORDER BY client_id NULLS LAST
     LIMIT 1`,
    [tenantId, clientId],
  );

  const aliasRes = await tx.query<{ alias: string; canonical_uom: string }>(
    'SELECT alias, canonical_uom FROM uom_aliases WHERE tenant_id = $1',
    [tenantId],
  );
  const uomAliases = new Map<string, string>();
  for (const a of aliasRes.rows) {
    uomAliases.set(a.alias.trim().toLowerCase(), a.canonical_uom.trim().toUpperCase());
  }

  const row = pRes.rows[0];
  const policy: TolerancePolicy = row
    ? {
        maxPriceVarianceBps: Number(row.max_price_variance_bps),
        maxRoundingDeltaMinor: BigInt(row.max_rounding_delta_minor),
        allowOverbillQty: row.allow_overbill_qty,
        allowShippingWithoutPo: row.allow_shipping_without_po,
        maxShippingPctOfSubtotalBps: Number(row.max_shipping_pct_of_subtotal),
        taxMode: row.tax_mode,
        ...(row.expected_tax_rate_bps !== null ? { expectedTaxRateBps: Number(row.expected_tax_rate_bps) } : {}),
        taxToleranceMinor: BigInt(row.tax_tolerance_minor),
        uomAliases,
      }
    : { ...DEFAULT_MVP_POLICY, uomAliases };

  return { policy, autoApproveMatched };
}

async function loadCandidatePoLines(
  tx: TenantDb,
  tenantId: string,
  clientId: string,
  poNumbers: string[],
): Promise<Map<string, PoLineInput>> {
  const poLinesMap = new Map<string, PoLineInput>();
  const normalizedPoNums = [...new Set(poNumbers.map((p) => p.trim().toLowerCase()).filter(Boolean))];
  if (normalizedPoNums.length === 0) return poLinesMap;

  // Step 1: Acquire row-level locks on candidate PO lines FIRST so concurrent transactions serialize
  const lockRes = await tx.query<{ po_line_id: string }>(
    `SELECT pli.id AS po_line_id
     FROM purchase_orders po
     JOIN po_line_items pli ON pli.purchase_order_id = po.id AND pli.tenant_id = po.tenant_id
     WHERE po.tenant_id = $1
       AND po.client_id = $2
       AND lower(trim(po.po_number)) = ANY($3::text[])
     FOR UPDATE OF pli`,
    [tenantId, clientId, normalizedPoNums],
  );
  if (lockRes.rows.length === 0) return poLinesMap;
  const lockedIds = lockRes.rows.map((r) => r.po_line_id);

  // Step 2: Now that locks are held, compute accepted_qty and prior_billed_qty on a fresh post-lock snapshot
  const res = await tx.query<{
    po_line_id: string;
    po_number: string;
    vendor_name: string;
    currency: string;
    uom: string;
    unit_price_minor: string;
    ordered_qty: string;
    item_code: string | null;
    line_no: number;
    accepted_qty: string;
    prior_billed_qty: string;
  }>(
    `SELECT pli.id AS po_line_id,
            po.po_number,
            v.name AS vendor_name,
            po.currency,
            pli.uom,
            pli.unit_price_minor::text,
            pli.ordered_qty::text,
            pli.item_code,
            pli.line_no,
            COALESCE((
              SELECT SUM(grli.accepted_qty)
              FROM goods_receipt_line_items grli
              JOIN goods_receipts gr ON gr.id = grli.goods_receipt_id
              WHERE grli.po_line_item_id = pli.id
                AND grli.tenant_id = pli.tenant_id
                AND gr.status = 'posted'
            ), 0)::text AS accepted_qty,
            COALESCE((
              SELECT SUM(ili.quantity)
              FROM invoice_line_items ili
              JOIN invoices inv ON inv.id = ili.invoice_id
              WHERE ili.po_line_item_id = pli.id
                AND ili.tenant_id = pli.tenant_id
                AND inv.status IN ('ready_to_approve', 'approved', 'synced')
            ), 0)::text AS prior_billed_qty
     FROM po_line_items pli
     JOIN purchase_orders po ON po.id = pli.purchase_order_id AND po.tenant_id = pli.tenant_id
     JOIN vendors v ON v.id = po.vendor_id AND v.tenant_id = po.tenant_id
     WHERE pli.id = ANY($1::uuid[]) AND pli.tenant_id = $2`,
    [lockedIds, tenantId],
  );

  for (const r of res.rows) {
    const cur = asCurrencyCode(r.currency);
    poLinesMap.set(r.po_line_id, {
      poLineId: r.po_line_id,
      poNumber: r.po_number,
      vendorName: r.vendor_name,
      itemCode: r.item_code,
      lineNo: Number(r.line_no),
      currency: cur,
      uom: r.uom,
      unitPriceMinor: Money.of(BigInt(r.unit_price_minor), cur),
      orderedQtyDecimal: String(r.ordered_qty),
      acceptedReceiptQtyDecimal: String(r.accepted_qty),
      priorBilledQtyDecimal: String(r.prior_billed_qty),
    });
  }

  return poLinesMap;
}

async function upsertVendor(
  tx: TenantDb,
  tenantId: string,
  clientId: string,
  vendorName: string,
  currency: string,
): Promise<string> {
  const normalized = vendorName.trim().toLowerCase().replace(/\s+/g, ' ');
  const existing = await tx.query<{ id: string }>(
    `SELECT id FROM vendors WHERE tenant_id = $1 AND client_id = $2 AND normalized_name = $3 LIMIT 1`,
    [tenantId, clientId, normalized],
  );
  if (existing.rows[0]) return existing.rows[0].id;

  const id = randomUUID();
  await tx.query(
    `INSERT INTO vendors (id, tenant_id, client_id, name, normalized_name, currency)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, tenantId, clientId, vendorName.trim(), normalized, currency],
  );
  return id;
}

async function recordException(
  tx: TenantDb,
  tenantId: string,
  clientId: string,
  invoiceId: string,
  code: string,
  severity: 'warning' | 'high' | 'critical',
  details: unknown,
): Promise<void> {
  await tx.query(
    `INSERT INTO reconciliation_exceptions (tenant_id, client_id, invoice_id, exception_code, severity, status, actual_value)
     VALUES ($1, $2, $3, $4, $5, 'open', $6::jsonb)`,
    [tenantId, clientId, invoiceId, code, severity, JSON.stringify(details)],
  );
}

async function appendSystemAudit(
  tx: TenantDb,
  tenantId: string,
  clientId: string,
  invoiceId: string,
  actorId: string,
  action: string,
  beforeState: unknown,
  afterState: unknown,
): Promise<void> {
  const eventHash = createHash('sha256')
    .update(`${tenantId}|${invoiceId}|${action}|${JSON.stringify(afterState)}`)
    .digest();
  await tx.query(
    `INSERT INTO reconciliation_audit_logs
       (tenant_id, client_id, actor_type, actor_id, aggregate_type, aggregate_id, action, before_state, after_state, event_hash)
     VALUES ($1, $2, 'system', $3, 'invoice', $4, $5, $6::jsonb, $7::jsonb, $8)`,
    [
      tenantId,
      clientId,
      actorId,
      invoiceId,
      action,
      JSON.stringify(beforeState),
      JSON.stringify(afterState),
      eventHash,
    ],
  );
}

function mergeExtractions(
  textRes: { data: ExtractedInvoiceDto; meta: { model: string; inputTokens: number; outputTokens: number; costMicroUsd: number } } | null,
  visionResults: Array<{ data: ExtractedInvoiceDto; meta: { model: string; inputTokens: number; outputTokens: number; costMicroUsd: number } }>,
): {
  data: ExtractedInvoiceDto;
  method: 'text' | 'vision' | 'mixed';
  model: string;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number;
} {
  const all = [...(textRes ? [textRes] : []), ...visionResults];
  const primary = all[0]!;
  const method: 'text' | 'vision' | 'mixed' =
    textRes && visionResults.length > 0 ? 'mixed' : visionResults.length > 0 ? 'vision' : 'text';

  if (all.length === 1) {
    return {
      data: primary.data,
      method,
      model: primary.meta.model,
      inputTokens: primary.meta.inputTokens,
      outputTokens: primary.meta.outputTokens,
      costMicroUsd: primary.meta.costMicroUsd,
    };
  }

  const mergedLines = all.flatMap((r) => r.data.lineItems);
  const mergedPos = [...new Set(all.flatMap((r) => r.data.poReferences))];
  const lastWithTotal = [...all].reverse().find((r) => r.data.totalMinor !== null) ?? primary;

  return {
    data: {
      ...primary.data,
      vendorName: primary.data.vendorName ?? lastWithTotal.data.vendorName,
      invoiceNumber: primary.data.invoiceNumber ?? lastWithTotal.data.invoiceNumber,
      invoiceDate: primary.data.invoiceDate ?? lastWithTotal.data.invoiceDate,
      currency: primary.data.currency ?? lastWithTotal.data.currency,
      subtotalMinor: lastWithTotal.data.subtotalMinor ?? primary.data.subtotalMinor,
      taxMinor: lastWithTotal.data.taxMinor ?? primary.data.taxMinor,
      totalMinor: lastWithTotal.data.totalMinor ?? primary.data.totalMinor,
      poReferences: mergedPos,
      lineItems: mergedLines,
    },
    method,
    model: primary.meta.model,
    inputTokens: all.reduce((s, r) => s + r.meta.inputTokens, 0),
    outputTokens: all.reduce((s, r) => s + r.meta.outputTokens, 0),
    costMicroUsd: all.reduce((s, r) => s + r.meta.costMicroUsd, 0),
  };
}

export async function processReconcileJob(job: ClaimedJob, deps: WorkerDeps): Promise<void> {
  const payload = job.payload as {
    tenantId: string;
    clientId: string;
    documentId: string;
    invoiceId: string;
    objectKey: string;
    sha256Hex: string;
  };
  const tenantId = job.tenant_id ?? payload.tenantId;
  if (!tenantId) {
    throw new Error('MISSING_TENANT_ID');
  }

  // Stage A (in RLS tenant context): verify persisted invoice/document, check sha256 duplicate, reserve quota idempotently
  const preCheck = await withWorkerTenant(deps.pool, tenantId, async (tx) => {
    await ensureCurrenciesLoaded(tx);

    const invCheck = await tx.query<{ id: string; client_id: string; status: string }>(
      `SELECT i.id, i.client_id, i.status
       FROM invoices i
       JOIN documents d ON d.id = i.document_id
       WHERE i.id = $1 AND i.tenant_id = $2 AND d.id = $3`,
      [payload.invoiceId, tenantId, payload.documentId],
    );
    const invRow = invCheck.rows[0];
    if (!invRow) {
      throw new Error('INVOICE_OR_DOCUMENT_NOT_FOUND');
    }

    const shaBuf = Buffer.from(payload.sha256Hex, 'hex');
    const dupRes = await tx.query<{ id: string }>(
      `SELECT i.id
       FROM invoices i
       JOIN documents d ON d.id = i.document_id
       WHERE i.tenant_id = $1 AND i.client_id = $2 AND d.content_sha256 = $3
         AND i.id <> $4 AND i.status NOT IN ('rejected', 'duplicate', 'failed')
       LIMIT 1`,
      [tenantId, invRow.client_id, shaBuf, payload.invoiceId],
    );
    if (dupRes.rows[0]) {
      await tx.query(
        `UPDATE invoices SET status = 'duplicate', match_status = 'exception', updated_at = now() WHERE id = $1`,
        [payload.invoiceId],
      );
      await recordException(tx, tenantId, invRow.client_id, payload.invoiceId, 'DUPLICATE_EXACT_SHA256', 'high', {
        matchedInvoiceId: dupRes.rows[0].id,
      });
      await appendSystemAudit(tx, tenantId, invRow.client_id, payload.invoiceId, 'system:worker', 'invoice_duplicate_sha256', { status: invRow.status }, { status: 'duplicate', matchedInvoiceId: dupRes.rows[0].id });
      return { action: 'done' as const, clientId: invRow.client_id, prevStatus: invRow.status };
    }

    // Idempotent quota reservation: only reserve once per invoiceId across retries!
    const existingLedger = await tx.query<{ status: string }>(
      'SELECT status FROM extraction_quota_ledger WHERE invoice_id = $1',
      [payload.invoiceId],
    );
    if (!existingLedger.rows[0]) {
      const qRes = await tx.query(
        `UPDATE tenants
         SET monthly_extractions_used = CASE
               WHEN monthly_extractions_period = (date_trunc('month', now() AT TIME ZONE 'UTC'))::date
               THEN monthly_extractions_used + 1 ELSE 1 END,
             monthly_extractions_period = (date_trunc('month', now() AT TIME ZONE 'UTC'))::date
         WHERE id = $1
           AND (monthly_extractions_period <> (date_trunc('month', now() AT TIME ZONE 'UTC'))::date OR monthly_extractions_used < monthly_extraction_limit)
         RETURNING monthly_extractions_used`,
        [tenantId],
      );
      if (qRes.rows.length === 0) {
        await tx.query(
          `UPDATE invoices SET status = 'quota_exceeded', match_status = 'exception', updated_at = now() WHERE id = $1`,
          [payload.invoiceId],
        );
        await recordException(tx, tenantId, invRow.client_id, payload.invoiceId, 'QUOTA_EXCEEDED', 'high', {
          reason: 'Monthly extraction quota reached',
        });
        await appendSystemAudit(tx, tenantId, invRow.client_id, payload.invoiceId, 'system:worker', 'invoice_quota_exceeded', { status: invRow.status }, { status: 'quota_exceeded' });
        return { action: 'done' as const, clientId: invRow.client_id, prevStatus: invRow.status };
      }

      await tx.query(
        `INSERT INTO extraction_quota_ledger (invoice_id, tenant_id, period, status)
         VALUES ($1, $2, (date_trunc('month', now() AT TIME ZONE 'UTC'))::date, 'reserved')`,
        [payload.invoiceId, tenantId],
      );
    }

    await tx.query(`UPDATE invoices SET status = 'extracting', updated_at = now() WHERE id = $1`, [
      payload.invoiceId,
    ]);
    return { action: 'extract' as const, clientId: invRow.client_id, prevStatus: invRow.status };
  });

  if (preCheck.action === 'done') {
    return;
  }

  // Stage B (off-DB CPU/network): Parse PDF, classify pages, run text + vision extraction
  const pdfBuf = await deps.artifacts.getObject(payload.objectKey);
  let parsedPdf;
  try {
    parsedPdf = await extractAndClassifyPdfInWorker(pdfBuf);
  } catch (err) {
    // Refund quota on non-retryable PDF parse failure before extraction
    await withWorkerTenant(deps.pool, tenantId, async (tx) => {
      const refunded = await tx.query(
        `UPDATE extraction_quota_ledger SET status = 'refunded' WHERE invoice_id = $1 AND status = 'reserved' RETURNING invoice_id`,
        [payload.invoiceId],
      );
      if (refunded.rows.length > 0) {
        await tx.query(
          `UPDATE tenants SET monthly_extractions_used = GREATEST(0, monthly_extractions_used - 1) WHERE id = $1`,
          [tenantId],
        );
      }
      await tx.query(`UPDATE invoices SET status = 'failed', updated_at = now() WHERE id = $1`, [
        payload.invoiceId,
      ]);
    });
    throw err;
  }

  const keptPages = parsedPdf.pages.filter((p) => !p.skipped);
  const allKeptText = keptPages.map((p) => p.text).join('\n');
  const preExtractionInj = detectPromptInjection(allKeptText);
  if (preExtractionInj.detected) {
    // Fail closed BEFORE invoking the LLM: quarantine document, record critical exception, refund quota
    await withWorkerTenant(deps.pool, tenantId, async (tx) => {
      const refunded = await tx.query(
        `UPDATE extraction_quota_ledger SET status = 'refunded' WHERE invoice_id = $1 AND status = 'reserved' RETURNING invoice_id`,
        [payload.invoiceId],
      );
      if (refunded.rows.length > 0) {
        await tx.query(
          `UPDATE tenants SET monthly_extractions_used = GREATEST(0, monthly_extractions_used - 1) WHERE id = $1`,
          [tenantId],
        );
      }
      const quarantineReason = `PROMPT_INJECTION_DETECTED:${preExtractionInj.matchedPatterns.join(',')}`;
      await tx.query(
        `UPDATE documents SET ingestion_state = 'quarantined', quarantine_reason = $2 WHERE id = $1 AND tenant_id = $3`,
        [payload.documentId, quarantineReason, tenantId],
      );
      await tx.query(
        `UPDATE reconciliation_exceptions
         SET status = 'resolved', resolution_code = 'SUPERSEDED', resolved_at = now(), row_version = row_version + 1
         WHERE tenant_id = $1 AND invoice_id = $2 AND status IN ('open', 'assigned', 'in_review')`,
        [tenantId, payload.invoiceId],
      );
      await tx.query(
        `UPDATE invoices SET status = 'needs_review', match_status = 'exception', updated_at = now() WHERE id = $1 AND tenant_id = $2`,
        [payload.invoiceId, tenantId],
      );
      await recordException(tx, tenantId, preCheck.clientId, payload.invoiceId, 'PROMPT_INJECTION_DETECTED', 'critical', {
        stage: 'pre_llm_text_scan',
        matchedPatterns: preExtractionInj.matchedPatterns,
      });
      await appendSystemAudit(
        tx,
        tenantId,
        preCheck.clientId,
        payload.invoiceId,
        'system:worker',
        'prompt_injection_detected',
        { status: preCheck.prevStatus },
        { status: 'needs_review', quarantined: true, matchedPatterns: preExtractionInj.matchedPatterns },
      );
    });
    return;
  }

  const textPages = keptPages.filter((p) => !p.requiresVision);
  const visionPages = keptPages.filter((p) => p.requiresVision);
  const combinedText = textPages.map((p) => p.text).join('\n');

  let textRes: { data: ExtractedInvoiceDto; meta: { model: string; inputTokens: number; outputTokens: number; costMicroUsd: number } } | null = null;
  const visionResults: Array<{ data: ExtractedInvoiceDto; meta: { model: string; inputTokens: number; outputTokens: number; costMicroUsd: number } }> = [];
  const visionOcrTexts: string[] = [];

  try {
    textRes =
      textPages.length > 0
        ? await deps.extractor.extractFromText({
            pages: textPages.map((p) => ({ pageNumber: p.pageNumber, text: p.text })),
            idempotencyKey: `${payload.sha256Hex}:text`,
          })
        : null;

    const rasterizer = deps.rasterizePdfPage ?? rasterizePdfPageToJpegBase64;
    if (visionPages.length > 0) {
      for (const vp of visionPages.slice(0, 10)) {
        const jpegBase64 = await rasterizer(pdfBuf, vp.pageNumber);
        const vr = await deps.extractor.extractFromPageImage({
          pageNumber: vp.pageNumber,
          jpegBase64,
          idempotencyKey: `${payload.sha256Hex}:p${vp.pageNumber}`,
        });
        visionResults.push(vr);
        if (deps.visionOcrSecondPass) {
          visionOcrTexts.push(await deps.visionOcrSecondPass(jpegBase64));
        }
      }
    }

    if (!textRes && visionResults.length === 0) {
      // Fallback if no rasterizer configured for scanned pages
      const fallbackRes = await deps.extractor.extractFromText({
        pages: keptPages.map((p) => ({ pageNumber: p.pageNumber, text: p.text })),
        idempotencyKey: payload.sha256Hex,
      });
      visionResults.push(fallbackRes);
    }
  } catch (extractErr) {
    const errName = extractErr instanceof Error ? extractErr.name : '';
    if (errName === 'ZodError' || (extractErr instanceof Error && extractErr.message.includes('invalid_enum_value'))) {
      await withWorkerTenant(deps.pool, tenantId, async (tx) => {
        await tx.query(
          `UPDATE invoices SET status = 'needs_review', match_status = 'exception', updated_at = now() WHERE id = $1 AND tenant_id = $2`,
          [payload.invoiceId, tenantId],
        );
        await recordException(tx, tenantId, preCheck.clientId, payload.invoiceId, 'EXTRACTION_INCOMPLETE', 'high', {
          reason: 'Model output failed structured schema validation',
          detail: extractErr instanceof Error ? extractErr.message.slice(0, 400) : String(extractErr),
        });
        await appendSystemAudit(
          tx,
          tenantId,
          preCheck.clientId,
          payload.invoiceId,
          'system:worker',
          'extraction_schema_invalid',
          { status: 'extracting' },
          { status: 'needs_review' },
        );
      });
      return;
    }
    throw extractErr;
  }

  const merged = mergeExtractions(textRes, visionResults);
  const data = merged.data;

  // Stage C (in single RLS tenant transaction): grounding, PO/receipt load (FOR UPDATE), 3-way match, full persistence & audit
  await withWorkerTenant(deps.pool, tenantId, async (tx) => {
    await ensureCurrenciesLoaded(tx);

    await tx.query(
      `INSERT INTO extraction_runs
         (tenant_id, client_id, document_id, idempotency_key, model_name, method, prompt_version, schema_version, status, input_tokens, output_tokens, image_pages, cost_microusd, completed_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'v1', 'v1', 'succeeded', $7, $8, $9, $10, now())
       ON CONFLICT (tenant_id, client_id, idempotency_key) DO UPDATE SET
         status = 'succeeded',
         completed_at = now()`,
      [
        tenantId,
        preCheck.clientId,
        payload.documentId,
        `${payload.documentId}:${payload.sha256Hex}`,
        merged.model,
        merged.method,
        merged.inputTokens,
        merged.outputTokens,
        visionPages.length,
        merged.costMicroUsd,
      ],
    );

    // Resolve any prior open exceptions from an earlier attempt (e.g. waiting_for_receipt -> re-run)
    await tx.query(
      `UPDATE reconciliation_exceptions
       SET status = 'resolved', resolution_code = 'SUPERSEDED_BY_RERUN', resolved_at = now(), row_version = row_version + 1
       WHERE tenant_id = $1 AND invoice_id = $2 AND status IN ('open', 'assigned', 'in_review')`,
      [tenantId, payload.invoiceId],
    );

    const dtoInjection = detectInjectionInDto(data);
    if (dtoInjection.detected) {
      const quarantineReason = `PROMPT_INJECTION_DETECTED:${dtoInjection.matchedPatterns.join(',')}`;
      await tx.query(
        `UPDATE documents SET ingestion_state = 'quarantined', quarantine_reason = $2 WHERE id = $1 AND tenant_id = $3`,
        [payload.documentId, quarantineReason, tenantId],
      );
      await tx.query(
        `UPDATE invoices SET status = 'needs_review', match_status = 'exception', updated_at = now() WHERE id = $1 AND tenant_id = $2`,
        [payload.invoiceId, tenantId],
      );
      await recordException(tx, tenantId, preCheck.clientId, payload.invoiceId, 'PROMPT_INJECTION_DETECTED', 'critical', {
        stage: 'post_extraction_dto_scan',
        matchedPatterns: dtoInjection.matchedPatterns,
      });
      await appendSystemAudit(
        tx,
        tenantId,
        preCheck.clientId,
        payload.invoiceId,
        'system:worker',
        'prompt_injection_detected',
        { status: 'extracting' },
        { status: 'needs_review', quarantined: true, matchedPatterns: dtoInjection.matchedPatterns },
      );
      return;
    }

    const groundingSource =
      merged.method === 'text'
        ? combinedText
        : visionOcrTexts.length > 0
          ? `${combinedText}\n${visionOcrTexts.join('\n')}`
          : null;

    if (groundingSource !== null) {
      let exp = 2;
      if (data.currency) {
        try {
          exp = currencyExponent(asCurrencyCode(data.currency));
        } catch {
          exp = 2;
        }
      }
      const grounding = verifyExtractionGrounding(data, groundingSource, exp);
      if (grounding.injectionDetected) {
        const quarantineReason = `PROMPT_INJECTION_DETECTED:${(grounding.matchedInjectionPatterns ?? []).join(',')}`;
        await tx.query(
          `UPDATE documents SET ingestion_state = 'quarantined', quarantine_reason = $2 WHERE id = $1 AND tenant_id = $3`,
          [payload.documentId, quarantineReason, tenantId],
        );
        await tx.query(
          `UPDATE invoices SET status = 'needs_review', match_status = 'exception', updated_at = now() WHERE id = $1 AND tenant_id = $2`,
          [payload.invoiceId, tenantId],
        );
        await recordException(tx, tenantId, preCheck.clientId, payload.invoiceId, 'PROMPT_INJECTION_DETECTED', 'critical', grounding);
        await appendSystemAudit(tx, tenantId, preCheck.clientId, payload.invoiceId, 'system:worker', 'prompt_injection_detected', { status: 'extracting' }, { status: 'needs_review', quarantined: true, grounding });
        return;
      }
      if (!grounding.grounded) {
        await tx.query(
          `UPDATE invoices SET status = 'needs_review', match_status = 'exception', updated_at = now() WHERE id = $1 AND tenant_id = $2`,
          [payload.invoiceId, tenantId],
        );
        await recordException(tx, tenantId, preCheck.clientId, payload.invoiceId, 'EXTRACTION_UNGROUNDED', 'critical', grounding);
        await appendSystemAudit(tx, tenantId, preCheck.clientId, payload.invoiceId, 'system:worker', 'extraction_ungrounded', { status: 'extracting' }, { status: 'needs_review', grounding });
        return;
      }
    }

    const completeness = validateExtractionCompleteness(data);
    if (!completeness.complete) {
      await tx.query(
        `UPDATE invoices SET status = 'needs_review', match_status = 'exception', updated_at = now() WHERE id = $1`,
        [payload.invoiceId],
      );
      await recordException(tx, tenantId, preCheck.clientId, payload.invoiceId, 'EXTRACTION_INCOMPLETE', 'high', {
        missingFields: completeness.missingFields,
      });
      await appendSystemAudit(tx, tenantId, preCheck.clientId, payload.invoiceId, 'system:worker', 'extraction_incomplete', { status: 'extracting' }, { status: 'needs_review', missingFields: completeness.missingFields });
      return;
    }

    const cur = asCurrencyCode(data.currency!);
    const totalMinor = BigInt(data.totalMinor!);
    const subtotalMinor = BigInt(data.subtotalMinor ?? data.totalMinor!);
    const taxMinor = BigInt(data.taxMinor ?? 0);
    const shippingMinor = BigInt(data.shippingMinor ?? 0);
    const discountMinor = BigInt(data.discountMinor ?? 0);
    const fpStr = computeCanonicalFingerprint(
      data.vendorName!,
      data.invoiceNumber!,
      totalMinor,
      data.currency!,
      data.invoiceDate!,
    );
    const fp = createHash('sha256').update(fpStr).digest();

    // Serialize concurrent invoices with same canonical fingerprint via advisory xact lock
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`${preCheck.clientId}:${fpStr}`]);

    const fpDup = await tx.query<{ id: string }>(
      `SELECT id FROM invoices
       WHERE tenant_id = $1 AND client_id = $2 AND canonical_fingerprint = $3
         AND id <> $4 AND status NOT IN ('rejected', 'duplicate', 'failed')
       LIMIT 1`,
      [tenantId, preCheck.clientId, fp, payload.invoiceId],
    );

    const vendorId = await upsertVendor(tx, tenantId, preCheck.clientId, data.vendorName!, data.currency!);
    const { policy, autoApproveMatched } = await loadTenantPolicyAndAliases(tx, tenantId, preCheck.clientId);

    const allPoNums = [
      ...data.poReferences,
      ...data.lineItems.map((l) => l.poNumber ?? '').filter(Boolean),
    ];
    const poLinesMap = await loadCandidatePoLines(tx, tenantId, preCheck.clientId, allPoNums);

    const header: InvoiceHeaderInput = {
      documentType: data.documentType,
      currency: cur,
      subtotalMinor: Money.of(subtotalMinor, cur),
      shippingMinor: Money.of(shippingMinor, cur),
      discountMinor: Money.of(discountMinor, cur),
      taxMinor: Money.of(taxMinor, cur),
      totalMinor: Money.of(totalMinor, cur),
      vendorName: data.vendorName!,
      invoiceNumber: data.invoiceNumber!,
      invoiceDate: data.invoiceDate!,
      ...(fpDup.rows[0] ? { canonicalFingerprintMatchedInvoiceId: fpDup.rows[0].id } : {}),
    };

    const domainLines: InvoiceLineInput[] = data.lineItems.map((l, idx) => ({
      lineNo: idx + 1,
      itemCode: l.itemCode,
      description: l.description,
      quantityDecimal: l.quantity ?? '0',
      uom: l.uom ?? '',
      unitPriceMinor: Money.of(BigInt(l.unitPriceMinor ?? 0), cur),
      lineTotalMinor: Money.of(BigInt(l.lineTotalMinor ?? 0), cur),
      poLineId: null,
      poNumber: l.poNumber ?? data.poReferences[0] ?? null,
      evidencePage: l.page,
    }));

    const decision = evaluateThreeWayMatch(header, domainLines, poLinesMap, policy);

    let nextStatus: string = 'needs_review';
    let nextMatch: string = 'exception';
    let actorId = 'system:worker';

    if (decision.kind === 'duplicate_candidate') {
      nextStatus = 'duplicate';
      nextMatch = 'exception';
      await recordException(tx, tenantId, preCheck.clientId, payload.invoiceId, 'DUPLICATE_CANONICAL_FINGERPRINT', 'high', decision);
    } else if (decision.kind === 'unsupported_document') {
      nextStatus = 'unsupported_document';
      nextMatch = 'not_applicable';
    } else if (decision.kind === 'waiting_for_receipt') {
      nextStatus = 'waiting_for_receipt';
      nextMatch = 'waiting_for_receipt';
    } else if (decision.kind === 'matched') {
      nextMatch = 'matched';
      if (autoApproveMatched) {
        nextStatus = 'approved';
        actorId = 'system:policy_pass';
      } else {
        nextStatus = 'ready_to_approve';
      }
    } else if (decision.kind === 'exception') {
      nextStatus = 'needs_review';
      nextMatch = 'exception';
      for (const reason of decision.reasons) {
        await recordException(tx, tenantId, preCheck.clientId, payload.invoiceId, reason, decision.severity, {
          poReferences: allPoNums,
        });
      }
    }

    // Persist invoice header + decision JSON
    await tx.query(
      `UPDATE invoices
       SET vendor_id = $2,
           invoice_number = $3,
           invoice_date = $4,
           due_date = $5,
           currency = $6,
           subtotal_minor = $7,
           tax_minor = $8,
           shipping_minor = $9,
           discount_minor = $10,
           total_minor = $11,
           canonical_fingerprint = $12,
           status = $13::document_status,
           match_status = $14::match_status,
           match_decision_json = $15::jsonb,
           updated_at = now()
       WHERE id = $1`,
      [
        payload.invoiceId,
        vendorId,
        data.invoiceNumber,
        data.invoiceDate,
        data.dueDate,
        data.currency,
        subtotalMinor.toString(),
        taxMinor.toString(),
        shippingMinor.toString(),
        discountMinor.toString(),
        totalMinor.toString(),
        fp,
        nextStatus,
        nextMatch,
        JSON.stringify(decision),
      ],
    );

    // Persist invoice_line_items (with matched PO line ID + evidence)
    await tx.query('DELETE FROM invoice_line_items WHERE invoice_id = $1 AND tenant_id = $2', [
      payload.invoiceId,
      tenantId,
    ]);
    for (let i = 0; i < data.lineItems.length; i++) {
      const l = data.lineItems[i]!;
      const targetPo = (l.poNumber ?? data.poReferences[0] ?? '').trim().toLowerCase();
      const matchedPoLine = [...poLinesMap.values()].find(
        (p) =>
          p.poNumber.trim().toLowerCase() === targetPo &&
          ((l.itemCode && (p.itemCode ?? '').trim().toLowerCase() === l.itemCode.trim().toLowerCase()) ||
            p.lineNo === i + 1),
      );
      const snippet = data.evidence?.[`line_${i + 1}`]?.snippet ?? data.evidence?.total?.snippet ?? null;
      const conf = data.confidence?.total ?? null;
      await tx.query(
        `INSERT INTO invoice_line_items
           (tenant_id, client_id, invoice_id, line_no, item_code, description, normalized_description, quantity, uom, unit_price_minor, line_total_minor, po_line_item_id, evidence_page, evidence_snippet, extraction_confidence)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [
          tenantId,
          preCheck.clientId,
          payload.invoiceId,
          i + 1,
          l.itemCode,
          l.description,
          l.description.trim().toLowerCase(),
          l.quantity ?? '0',
          l.uom ?? 'EA',
          String(l.unitPriceMinor ?? 0),
          String(l.lineTotalMinor ?? 0),
          matchedPoLine?.poLineId ?? null,
          l.page,
          snippet,
          conf,
        ],
      );
    }

    await appendSystemAudit(
      tx,
      tenantId,
      preCheck.clientId,
      payload.invoiceId,
      actorId,
      `invoice_reconciled_${nextStatus}`,
      { status: 'extracting' },
      { status: nextStatus, matchStatus: nextMatch, decisionKind: decision.kind },
    );
  });
}

export async function processWebhookInbox(
  pool: pg.Pool,
  queue: PgJobQueue,
  artifacts: ArtifactStore,
): Promise<number> {
  // Note: webhook_inbox rows created by ledgermatch_webhook_ingest use process_status 'received' or 'queued'.
  // Tenant resolution happens from verified persisted records (clients / billing_subscriptions), NEVER payload tenant_id.
  const pending = await pool.query<{
    id: string;
    provider: string;
    tenant_id: string | null;
    client_id: string | null;
    raw_body: Buffer;
  }>('SELECT id, provider, tenant_id, client_id, raw_body FROM worker_claim_pending_webhooks(10)');

  let processedCount = 0;
  for (const row of pending.rows) {
    let resolvedTenantForRow: string | null = row.tenant_id;
    try {
      const body = JSON.parse(row.raw_body.toString('utf8')) as Record<string, unknown>;
      if (row.provider === 'mailtrap') {
        const toAddr = String(body['to'] ?? '').trim().toLowerCase();
        const clientRes = await pool.query<{ id: string; tenant_id: string }>(
          'SELECT id, tenant_id FROM worker_lookup_client_by_alias($1)',
          [toAddr],
        );
        const client = clientRes.rows[0];
        if (client) {
          resolvedTenantForRow = client.tenant_id;
          const attachments = Array.isArray(body['attachments'])
            ? (body['attachments'] as Array<{ filename?: string; contentBase64?: string; contentType?: string }>)
            : [];
          for (const att of attachments) {
            if (!att.contentBase64 || !(att.contentType ?? '').includes('pdf')) continue;
            const buf = Buffer.from(att.contentBase64, 'base64');
            const guard = validateUploadBuffer(buf);
            if (!guard.ok || guard.fileType !== 'pdf') continue;

            const docId = randomUUID();
            const invId = randomUUID();
            const key = `tenants/${client.tenant_id}/clients/${client.id}/${docId}.pdf`;
            await artifacts.putObject(key, buf, 'application/pdf');

            await withWorkerTenant(pool, client.tenant_id, async (tx) => {
              await tx.query(
                `INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, ingestion_state)
                 VALUES ($1, $2, $3, 'email', $4, 'application/pdf', $5, $6, $7, 'queued')`,
                [docId, client.tenant_id, client.id, att.filename ?? 'inbound.pdf', buf.length, Buffer.from(guard.sha256Hex, 'hex'), key],
              );
              await tx.query(
                `INSERT INTO invoices (id, tenant_id, client_id, document_id, status, match_status)
                 VALUES ($1, $2, $3, $4, 'queued', 'not_started')`,
                [invId, client.tenant_id, client.id, docId],
              );
            });

            await queue.enqueue(client.tenant_id, 'reconcile_invoice', {
              tenantId: client.tenant_id,
              clientId: client.id,
              documentId: docId,
              invoiceId: invId,
              objectKey: key,
              sha256Hex: guard.sha256Hex,
            });
          }
        }
      } else if (row.provider === 'dodo') {
        const eventType = String(body['type'] ?? body['event_type'] ?? '');
        const data = (body['data'] as Record<string, unknown> | undefined) ?? body;
        const subId = typeof data['subscription_id'] === 'string' ? data['subscription_id'] : null;
        const checkoutSessionId =
          typeof data['checkout_session_id'] === 'string'
            ? data['checkout_session_id']
            : typeof data['session_id'] === 'string'
              ? data['session_id']
              : null;
        const customerObj = data['customer'] as Record<string, unknown> | undefined;
        const custId =
          typeof data['customer_id'] === 'string'
            ? data['customer_id']
            : typeof customerObj?.['customer_id'] === 'string'
              ? customerObj['customer_id']
              : null;
        const periodEnd = typeof data['current_period_end'] === 'string' ? data['current_period_end'] : null;
        const eventId =
          typeof body['event_id'] === 'string'
            ? body['event_id']
            : typeof body['id'] === 'string'
              ? body['id']
              : `${eventType}:${subId ?? custId ?? row.id}`;

        // Resolve tenant from persisted billing_subscriptions, NEVER from untrusted payload tenant_id
        const subRes = await pool.query<{ worker_resolve_dodo_tenant: string | null }>(
          'SELECT worker_resolve_dodo_tenant($1, $2, $3)',
          [subId, custId, checkoutSessionId],
        );
        const resolvedTenantId = subRes.rows[0]?.worker_resolve_dodo_tenant ?? row.tenant_id;
        resolvedTenantForRow = resolvedTenantId;
        if (resolvedTenantId) {
          await withWorkerTenant(pool, resolvedTenantId, async (tx) => {
            const dedupe = await tx.query<{ event_id: string }>(
              `INSERT INTO billing_webhook_events (provider, event_id, event_type)
               VALUES ('dodo', $1, $2)
               ON CONFLICT (provider, event_id) DO NOTHING
               RETURNING event_id`,
              [eventId, eventType],
            );
            if (dedupe.rowCount === 0) return;

            if (eventType === 'subscription.active' || eventType === 'subscription.renewed') {
              const subUpd = await tx.query<{ plan_code: string }>(
                `UPDATE billing_subscriptions
                 SET subscription_status = 'active',
                     provider_subscription_id = COALESCE($2, provider_subscription_id),
                     provider_customer_id = COALESCE($3, provider_customer_id),
                     cancel_at_period_end = false,
                     grace_period_ends_at = NULL,
                     current_period_end = COALESCE($4::timestamptz, current_period_end),
                     last_event_id = $5,
                     updated_at = now()
                 WHERE tenant_id = $1
                   AND (
                     ($2::text IS NOT NULL AND provider_subscription_id = $2)
                     OR ($6::text IS NOT NULL AND dodo_checkout_session_id = $6)
                     OR ($2::text IS NULL AND $6::text IS NULL)
                   )
                 RETURNING plan_code`,
                [resolvedTenantId, subId, custId, periodEnd, eventId, checkoutSessionId],
              );
              const planCode = subUpd.rows[0]?.plan_code ?? 'pro';
              await tx.query(`UPDATE tenants SET plan_code = $2, updated_at = now() WHERE id = $1`, [
                resolvedTenantId,
                planCode,
              ]);
            } else if (eventType === 'subscription.cancelled' || eventType === 'subscription.canceled') {
              // Downgrade at period end, not immediately
              await tx.query(
                `UPDATE billing_subscriptions
                 SET cancel_at_period_end = true, last_event_id = $3, updated_at = now()
                 WHERE tenant_id = $1 AND ($2::text IS NULL OR provider_subscription_id = $2)`,
                [resolvedTenantId, subId, eventId],
              );
              console.log(JSON.stringify({ msg: 'email_provider_console', to: 'owner', tenantId: resolvedTenantId, template: 'subscription_cancelled_period_end' }));
            } else if (eventType === 'subscription.past_due' || eventType === 'subscription.on_hold') {
              await tx.query(
                `UPDATE billing_subscriptions
                 SET subscription_status = 'past_due',
                     grace_period_ends_at = now() + interval '7 days',
                     last_event_id = $3,
                     updated_at = now()
                 WHERE tenant_id = $1 AND ($2::text IS NULL OR provider_subscription_id = $2)`,
                [resolvedTenantId, subId, eventId],
              );
              console.log(JSON.stringify({ msg: 'email_provider_console', to: 'owner', tenantId: resolvedTenantId, template: 'payment_past_due_grace_period' }));
            } else if (eventType === 'subscription.expired' || eventType === 'payment.refunded' || eventType === 'refund.succeeded') {
              const newStatus = eventType.includes('refund') ? 'refunded' : 'expired';
              await tx.query(
                `UPDATE billing_subscriptions
                 SET subscription_status = $3, cancel_at_period_end = false, last_event_id = $4, updated_at = now()
                 WHERE tenant_id = $1 AND ($2::text IS NULL OR provider_subscription_id = $2)`,
                [resolvedTenantId, subId, newStatus, eventId],
              );
              await tx.query(`UPDATE tenants SET plan_code = 'pilot', updated_at = now() WHERE id = $1`, [
                resolvedTenantId,
              ]);
              console.log(JSON.stringify({ msg: 'email_provider_console', to: 'owner', tenantId: resolvedTenantId, template: `subscription_${newStatus}` }));
            }
          });
        }
      }

      await pool.query('SELECT worker_mark_webhook_status($1, $2, $3, NULL)', [
        row.id,
        'processed',
        resolvedTenantForRow,
      ]);
      processedCount += 1;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'err';
      console.error(JSON.stringify({ msg: 'webhook_inbox_error', id: row.id, err: errMsg }));
      await pool
        .query('SELECT worker_mark_webhook_status($1, $2, $3, $4)', [
          row.id,
          'failed',
          resolvedTenantForRow,
          errMsg.slice(0, 500),
        ])
        .catch(() => {});
    }
  }
  return processedCount;
}

export async function runRetentionCleanup(
  pool: pg.Pool,
  artifacts: ArtifactStore,
  retentionDays = 90,
): Promise<number> {
  let totalDeleted = 0;
  const tenantsRes = await pool.query<{ id: string }>('SELECT id FROM worker_list_tenant_ids()');
  for (const { id: tenant_id } of tenantsRes.rows) {
    while (true) {
      const deleted = await withWorkerTenant(pool, tenant_id, async (tx) => {
        const docs = await tx.query<{ id: string; object_key: string }>(
          `SELECT d.id, d.object_key FROM documents d
           WHERE d.tenant_id = $1
             AND d.received_at < now() - ($2::text || ' days')::interval
             AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.document_id = d.id)
           LIMIT 100`,
          [tenant_id, String(retentionDays)],
        );
        for (const d of docs.rows) {
          await artifacts.deleteObject(d.object_key).catch(() => {});
        }
        if (docs.rows.length > 0) {
          const ids = docs.rows.map((d) => d.id);
          await tx.query('DELETE FROM document_pages WHERE document_id = ANY($1::uuid[]) AND tenant_id = $2', [ids, tenant_id]);
          await tx.query('DELETE FROM extraction_runs WHERE document_id = ANY($1::uuid[]) AND tenant_id = $2', [ids, tenant_id]);
          await tx.query('DELETE FROM documents WHERE id = ANY($1::uuid[]) AND tenant_id = $2', [ids, tenant_id]);
        }
        await tx.query(
          `DELETE FROM webhook_inbox WHERE tenant_id = $1 AND received_at < now() - ($2::text || ' days')::interval`,
          [tenant_id, String(retentionDays)],
        );
        return docs.rows.length;
      });
      totalDeleted += deleted;
      if (deleted < 100) break;
    }
  }
  await pool.query(`DELETE FROM jobs WHERE status = 'succeeded' AND finished_at < now() - interval '7 days'`);
  return totalDeleted;
}

async function main(): Promise<void> {
  const rootDir = resolve(import.meta.dirname, '../../..');
  const rootEnv = resolve(rootDir, '.env');
  if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

  const cfg = loadConfig();
  const pool = createPgPool(cfg.DATABASE_URL, {
    max: cfg.PG_POOL_MAX,
    sslMode: cfg.PG_SSL,
    statementTimeoutMs: cfg.STATEMENT_TIMEOUT_MS,
    idleInTransactionSessionTimeoutMs: cfg.IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
  });
  const queue = new PgJobQueue(pool);
  const artifacts = createArtifactStore({
    ...cfg,
    ARTIFACT_LOCAL_DIR: isAbsolute(cfg.ARTIFACT_LOCAL_DIR)
      ? cfg.ARTIFACT_LOCAL_DIR
      : resolve(rootDir, cfg.ARTIFACT_LOCAL_DIR),
  });
  const extractor: AiExtractorPort =
    cfg.AI_PROVIDER === 'gemini' && cfg.GEMINI_API_KEY && cfg.GEMINI_EXTRACTION_MODEL
      ? new GeminiInvoiceExtractor({ apiKey: cfg.GEMINI_API_KEY, model: cfg.GEMINI_EXTRACTION_MODEL })
      : new OpenAiInvoiceExtractor({
          ...(cfg.OPENAI_API_KEY !== undefined ? { apiKey: cfg.OPENAI_API_KEY } : {}),
          model: cfg.OPENAI_EXTRACTION_MODEL ?? 'heuristic-local',
        });

  const workerId = `${hostname()}-${process.pid}`;
  let stopping = false;
  const activeJobs = new Set<{ id: string; tag: string; promise: Promise<void> }>();

  const timers = [
    setInterval(() => {
      if (!stopping) void queue.sweepExpiredLeases().catch((err) => console.error(JSON.stringify({ msg: 'sweep_error', err: String(err) })));
    }, 15_000),
    setInterval(() => {
      if (!stopping) void processWebhookInbox(pool, queue, artifacts).catch((err) => console.error(JSON.stringify({ msg: 'webhook_poll_error', err: String(err) })));
    }, 5_000),
    setInterval(() => {
      if (!stopping) void runRetentionCleanup(pool, artifacts, cfg.RETENTION_DAYS).catch((err) => console.error(JSON.stringify({ msg: 'retention_error', err: String(err) })));
    }, 60 * 60 * 1000),
  ];

  const poller = async (slot: number) => {
    const tag = `${workerId}-${slot}`;
    while (!stopping) {
      const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
      if (rssMb > cfg.WORKER_MAX_RSS_MB) {
        console.warn(JSON.stringify({ msg: 'worker_rss_high', rssMb, limit: cfg.WORKER_MAX_RSS_MB }));
      }
      let job: ClaimedJob | null = null;
      try {
        job = await queue.claimNextJob(tag);
      } catch (err) {
        console.error(JSON.stringify({ msg: 'claim_next_job_error', slot, err: err instanceof Error ? err.message : String(err) }));
      }
      if (!job) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }

      const hb = setInterval(() => void queue.renewLease(job!.id, tag), 15_000);
      const runPromise = (async () => {
        try {
          if (job!.kind === 'reconcile_invoice') {
            await processReconcileJob(job!, { pool, queue, artifacts, extractor });
          } else if (job!.kind === 'qbo_sync') {
            await processQboSyncJob(job!, {
              pool,
              qboClientId: cfg.QBO_CLIENT_ID ?? '',
              qboClientSecret: cfg.QBO_CLIENT_SECRET ?? '',
              encryptionKeyBase64: cfg.TOKEN_ENCRYPTION_KEY_BASE64,
              encryptionKeyVersion: cfg.TOKEN_ENCRYPTION_KEY_VERSION,
            });
          } else if (job!.kind === 'retention') {
            await runRetentionCleanup(pool, artifacts, cfg.RETENTION_DAYS);
          } else {
            throw new Error(`UNKNOWN_JOB_KIND:${job!.kind}`);
          }
          await queue.completeJob(job!.id);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'job_failed';
          console.error(JSON.stringify({ msg: 'job_failed', jobId: job!.id, tenantId: job!.tenant_id, err: msg }));
          await queue.failJob(job!.id, msg, msg !== 'INVOICE_OR_DOCUMENT_NOT_FOUND');
        } finally {
          clearInterval(hb);
        }
      })();

      const entry = { id: job.id, tag, promise: runPromise };
      activeJobs.add(entry);
      try {
        await runPromise;
      } finally {
        activeJobs.delete(entry);
      }
    }
  };

  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    for (const t of timers) clearInterval(t);
    if (activeJobs.size > 0) {
      await Promise.race([
        Promise.allSettled([...activeJobs].map((j) => j.promise)),
        new Promise<void>((r) => setTimeout(r, 60_000)),
      ]);
      for (const rem of activeJobs) {
        await pool.query(
          `UPDATE jobs SET status = 'queued', locked_by = NULL, lease_expires_at = NULL WHERE id = $1::bigint AND locked_by = $2`,
          [rem.id, rem.tag],
        ).catch(() => {});
      }
    }
    await pool.end();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());

  console.info(JSON.stringify({ msg: 'ledgermatch_worker_started', workerId, concurrency: cfg.WORKER_CONCURRENCY }));
  for (let i = 0; i < cfg.WORKER_CONCURRENCY; i++) {
    void poller(i);
  }
}

if (process.argv[1]?.endsWith('worker.ts') || process.argv[1]?.endsWith('worker.js')) {
  void main();
}
