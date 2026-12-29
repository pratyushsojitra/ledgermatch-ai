import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { parseDecimalMicro } from '@ledgermatch/domain';
import {
  parseCsvRecords,
  parseDecimalToMinorUnits,
  type AiExtractorPort,
  type PoCsvRow,
  type ReconciliationRepositoryPort,
} from '@ledgermatch/application';
import {
  ForbiddenError,
  OptimisticLockConflictError,
  PostgresReconciliationRepository,
  validateUploadBuffer,
  type ArtifactStore,
  type PgJobQueue,
} from '@ledgermatch/infrastructure';
import type { EmailProvider } from '../auth/email-provider.js';
import {
  assertUuidParam,
  requireEmailVerified,
  requireRole,
  type RequireAuthHandler,
} from '../plugins/auth-guard.js';

function parseJsonBody<T>(raw: unknown, schema: z.ZodSchema<T>): T {
  let parsed: unknown;
  try {
    const buf = Buffer.isBuffer(raw) ? raw.toString('utf8') : JSON.stringify(raw ?? {});
    parsed = JSON.parse(buf || '{}');
  } catch {
    const err = new Error('INVALID_JSON_BODY') as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }
  return schema.parse(parsed);
}

const PoImportSchema = z.object({
  clientId: z.string().uuid(),
  rows: z
    .array(
      z.object({
        poNumber: z.string().trim().min(1).max(64),
        vendorName: z.string().trim().min(1).max(160),
        currency: z.string().trim().length(3),
        lineNo: z.number().int().positive(),
        itemCode: z.string().trim().nullable().default(null),
        description: z.string().trim().min(1).max(300),
        orderedQty: z.string().regex(/^\d+(\.\d{1,6})?$/),
        uom: z.string().trim().min(1).max(32),
        unitPriceMinor: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .max(500),
});

const ReceiptImportSchema = z.object({
  clientId: z.string().uuid(),
  rows: z
    .array(
      z.object({
        receiptNumber: z.string().trim().min(1).max(64),
        poNumber: z.string().trim().min(1).max(64),
        vendorName: z.string().trim().min(1).max(160),
        lineNo: z.number().int().positive(),
        receivedQty: z.string().regex(/^\d+(\.\d{1,6})?$/),
        acceptedQty: z.string().regex(/^\d+(\.\d{1,6})?$/),
        uom: z.string().trim().min(1).max(32),
      }),
    )
    .min(1)
    .max(500),
});

const ReconcileInvoiceSchema = z.object({
  clientId: z.string().uuid(),
  filename: z.string().trim().min(1).max(200),
  vendorName: z.string().trim().min(1).max(160),
  invoiceNumber: z.string().trim().min(1).max(64),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  currency: z.string().trim().length(3),
  poNumber: z.string().trim().max(64).nullable(),
  subtotalMinor: z.number().int().nonnegative(),
  taxMinor: z.number().int().nonnegative().default(0),
  shippingMinor: z.number().int().nonnegative().default(0),
  discountMinor: z.number().int().nonnegative().default(0),
  totalMinor: z.number().int().nonnegative(),
  lines: z
    .array(
      z.object({
        lineNo: z.number().int().positive(),
        itemCode: z.string().trim().nullable().default(null),
        description: z.string().trim().min(1).max(300),
        quantity: z.string().regex(/^\d+(\.\d{1,6})?$/),
        uom: z.string().trim().min(1).max(32),
        unitPriceMinor: z.number().int().nonnegative(),
        lineTotalMinor: z.number().int().nonnegative(),
        evidencePage: z.number().int().positive().default(1),
      }),
    )
    .min(1)
    .max(200),
});

const DecisionSchema = z.object({
  decision: z.enum(['approve', 'override', 'reject', 'hold']),
  reason: z.string().trim().max(500).optional(),
  expectedVersion: z.number().int().positive(),
});

export async function registerReconciliationRoutes(
  app: FastifyInstance,
  deps: {
    pool?: pg.Pool;
    repo: PostgresReconciliationRepository;
    extractor: AiExtractorPort;
    artifacts: ArtifactStore;
    jobQueue: PgJobQueue;
    requireAuth: RequireAuthHandler;
    requireTotpStepUp?: RequireAuthHandler;
    emailProvider?: EmailProvider;
    consumeUploadQuota?: (tenantId: string) => Promise<{ allowed: true } | { allowed: false; code: string }>;
  },
) {
  const { requireAuth } = deps;
  const stepUpHandlers = deps.requireTotpStepUp ? [requireAuth, deps.requireTotpStepUp] : [requireAuth];

  app.post('/v1/imports/purchase-orders-csv', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseJsonBody(
      request.body,
      z.object({
        clientId: z.string().uuid(),
        csvText: z.string().min(5).max(500_000),
        allOrNothing: z.boolean().optional(),
      }),
    );
    const records = parseCsvRecords(body.csvText);
    if (records.length === 0) {
      return reply.code(400).send({ error: 'EMPTY_CSV' });
    }

    const exponents =
      'getCurrencyExponents' in deps.repo && typeof deps.repo.getCurrencyExponents === 'function'
        ? await (deps.repo.getCurrencyExponents as () => Promise<Map<string, number>>)()
        : new Map<string, number>([['USD', 2], ['EUR', 2], ['GBP', 2], ['JPY', 0], ['KWD', 3]]);

    const PoCsvInputRowSchema = z.object({
      poNumber: z.string().trim().min(1),
      vendorName: z.string().trim().min(1),
      currency: z.string().trim().length(3).transform((s) => s.toUpperCase()),
      lineNo: z.coerce.number().int().positive(),
      itemCode: z.string().trim().nullable(),
      description: z.string().trim().min(1),
      orderedQty: z.string().trim().min(1),
      uom: z.string().trim().min(1),
      unitPriceRaw: z.string().trim().min(1),
    });

    const validRows: PoCsvRow[] = [];
    const rejected: Array<{ row: number; reason: string }> = [];

    records.forEach((r, idx) => {
      const rowNum = idx + 2;
      const parsed = PoCsvInputRowSchema.safeParse({
        poNumber: r['po_number'] || r['ponumber'] || '',
        vendorName: r['vendor_name'] || r['vendor'] || '',
        currency: r['currency'] || '',
        lineNo: r['line_no'] || r['lineno'] || idx + 1,
        itemCode: r['item_code'] || r['sku'] || null,
        description: r['description'] || 'PO Line',
        orderedQty: r['ordered_qty'] || r['qty'] || '',
        uom: r['uom'] || 'each',
        unitPriceRaw: r['unit_price'] ?? '',
      });
      if (!parsed.success) {
        rejected.push({
          row: rowNum,
          reason: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        });
        return;
      }
      const exp = exponents.get(parsed.data.currency);
      if (exp === undefined) {
        rejected.push({ row: rowNum, reason: `Unknown or inactive currency: ${parsed.data.currency}` });
        return;
      }
      try {
        const qtyMicro = parseDecimalMicro(parsed.data.orderedQty);
        if (qtyMicro <= 0n) {
          rejected.push({ row: rowNum, reason: 'ordered_qty must be positive' });
          return;
        }
        const unitPriceMinor = parseDecimalToMinorUnits(parsed.data.unitPriceRaw, exp);
        if (unitPriceMinor < 0n) {
          rejected.push({ row: rowNum, reason: 'unit_price cannot be negative' });
          return;
        }
        validRows.push({
          poNumber: parsed.data.poNumber,
          vendorName: parsed.data.vendorName,
          currency: parsed.data.currency,
          lineNo: parsed.data.lineNo,
          itemCode: parsed.data.itemCode,
          description: parsed.data.description,
          orderedQty: parsed.data.orderedQty,
          uom: parsed.data.uom,
          unitPriceMinor,
        });
      } catch (err) {
        rejected.push({ row: rowNum, reason: (err as Error).message });
      }
    });

    if (body.allOrNothing && rejected.length > 0) {
      return reply.code(400).send({ error: 'CSV_VALIDATION_FAILED', imported: 0, rejected });
    }

    const session = request.session!;
    let imported = 0;
    if (validRows.length > 0) {
      const res = await deps.repo.importPurchaseOrders(
        session.tenantId,
        session.membershipId,
        body.clientId,
        validRows,
      );
      imported = res.processedRows;
    }
    return reply.code(201).send({ imported, rejected });
  });

  app.post('/v1/imports/receipts-csv', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseJsonBody(
      request.body,
      z.object({
        clientId: z.string().uuid(),
        csvText: z.string().min(5).max(500_000),
        allOrNothing: z.boolean().optional(),
      }),
    );
    const records = parseCsvRecords(body.csvText);
    if (records.length === 0) {
      return reply.code(400).send({ error: 'EMPTY_CSV' });
    }

    const ReceiptInputRowSchema = z.object({
      receiptNumber: z.string().trim().min(1),
      poNumber: z.string().trim().min(1),
      vendorName: z.string().trim().min(1),
      lineNo: z.coerce.number().int().positive(),
      receivedQty: z.string().trim().min(1),
      acceptedQty: z.string().trim().min(1),
      uom: z.string().trim().min(1),
    });

    const validRows: Array<{
      receiptNumber: string;
      poNumber: string;
      vendorName: string;
      lineNo: number;
      receivedQty: string;
      acceptedQty: string;
      uom: string;
    }> = [];
    const rejected: Array<{ row: number; reason: string }> = [];

    records.forEach((r, idx) => {
      const rowNum = idx + 2;
      const parsed = ReceiptInputRowSchema.safeParse({
        receiptNumber: r['receipt_number'] || r['grn'] || `GRN-${idx + 1}`,
        poNumber: r['po_number'] || r['ponumber'] || '',
        vendorName: r['vendor_name'] || r['vendor'] || '',
        lineNo: r['line_no'] || r['lineno'] || 1,
        receivedQty: r['received_qty'] || r['qty'] || '',
        acceptedQty: r['accepted_qty'] || r['received_qty'] || r['qty'] || '',
        uom: r['uom'] || 'each',
      });
      if (!parsed.success) {
        rejected.push({
          row: rowNum,
          reason: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        });
        return;
      }
      try {
        if (parseDecimalMicro(parsed.data.receivedQty) < 0n || parseDecimalMicro(parsed.data.acceptedQty) < 0n) {
          rejected.push({ row: rowNum, reason: 'Quantities cannot be negative' });
          return;
        }
        validRows.push(parsed.data);
      } catch (err) {
        rejected.push({ row: rowNum, reason: (err as Error).message });
      }
    });

    if (body.allOrNothing && rejected.length > 0) {
      return reply.code(400).send({ error: 'CSV_VALIDATION_FAILED', imported: 0, rejected });
    }

    const session = request.session!;
    let imported = 0;
    if (validRows.length > 0) {
      const res = await deps.repo.importReceipts(
        session.tenantId,
        session.membershipId,
        body.clientId,
        validRows,
      );
      imported = res.processedRows;
    }
    return reply.code(201).send({ imported, rejected });
  });

  app.post('/v1/invoices/upload-pdf', { preHandler: [requireAuth, requireEmailVerified] }, async (request, reply) => {
    const query = request.query as { clientId?: unknown };
    const clientId = assertUuidParam(query.clientId, 'clientId');
    const file = await request.file();
    if (!file) {
      return reply.code(400).send({ error: 'MISSING_PDF_FILE' });
    }

    const buffer = await file.toBuffer();
    const guard = validateUploadBuffer(buffer);
    if (!guard.ok || guard.fileType !== 'pdf') {
      return reply.code(400).send({ error: guard.reason ?? 'INVALID_PDF' });
    }

    const session = request.session!;
    const hasClient = await deps.repo.clientExists(session.tenantId, session.membershipId, clientId);
    if (!hasClient) {
      return reply.code(404).send({ error: 'CLIENT_NOT_FOUND' });
    }

    if (deps.consumeUploadQuota) {
      const quota = await deps.consumeUploadQuota(session.tenantId);
      if (!quota.allowed) {
        return reply.code(402).send({ error: quota.code });
      }
    }

    const documentId = randomUUID();
    const objectKey = `tenants/${session.tenantId}/clients/${clientId}/${documentId}.pdf`;
    await deps.artifacts.putObject(objectKey, buffer, 'application/pdf');

    let queued: { documentId: string; invoiceId: string; status: 'queued' };
    try {
      queued = await deps.repo.queueInvoiceDocument(
        session.tenantId,
        session.membershipId,
        clientId,
        {
          documentId,
          filename: file.filename,
          sha256Hex: guard.sha256Hex,
          byteSize: buffer.length,
          objectKey,
          createdBy: session.userId,
        },
      );

      await deps.jobQueue.enqueue(session.tenantId, 'reconcile_invoice', {
        tenantId: session.tenantId,
        clientId,
        documentId: queued.documentId,
        invoiceId: queued.invoiceId,
        objectKey,
        sha256Hex: guard.sha256Hex,
      });
    } catch (err) {
      await deps.artifacts.deleteObject(objectKey).catch(() => {});
      throw err;
    }

    return reply.code(202).send(queued);
  });

  app.get('/v1/invoices/:id/status', { preHandler: [requireAuth] }, async (request, reply) => {
    const id = (request.params as { id: string }).id;
    assertUuidParam(id, 'invoiceId');
    const session = request.session!;
    const status = await deps.repo.getInvoiceStatus(session.tenantId, session.membershipId, id);
    if (!status) {
      return reply.code(404).send({ error: 'INVOICE_NOT_FOUND' });
    }
    return reply.code(200).send(status);
  });

  app.post('/v1/imports/purchase-orders', { preHandler: [requireAuth] }, async (request, reply) => {
    const input = parseJsonBody(request.body, PoImportSchema);
    const session = request.session!;
    const res = await deps.repo.importPurchaseOrders(
      session.tenantId,
      session.membershipId,
      input.clientId,
      input.rows.map((r) => ({ ...r, itemCode: r.itemCode ?? null })),
    );
    return reply.code(201).send(res);
  });

  app.post('/v1/imports/receipts', { preHandler: [requireAuth] }, async (request, reply) => {
    const input = parseJsonBody(request.body, ReceiptImportSchema);
    const session = request.session!;
    const res = await deps.repo.importReceipts(
      session.tenantId,
      session.membershipId,
      input.clientId,
      input.rows,
    );
    return reply.code(201).send(res);
  });

  app.post('/v1/invoices/reconcile', { preHandler: [requireAuth, requireEmailVerified] }, async (request, reply) => {
    const input = parseJsonBody(request.body, ReconcileInvoiceSchema);
    const session = request.session!;
    if (deps.consumeUploadQuota) {
      const quota = await deps.consumeUploadQuota(session.tenantId);
      if (!quota.allowed) {
        return reply.code(402).send({ error: quota.code });
      }
    }
    const payloadStr = JSON.stringify(input);
    const sha256Hex = createHash('sha256').update(payloadStr).digest('hex');

    const res = await deps.repo.ingestAndReconcileInvoice(
      session.tenantId,
      session.membershipId,
      input.clientId,
      {
        ...input,
        createdBy: session.userId,
        taxMinor: input.taxMinor ?? 0,
        shippingMinor: input.shippingMinor ?? 0,
        discountMinor: input.discountMinor ?? 0,
        lines: input.lines.map((l) => ({
          ...l,
          itemCode: l.itemCode ?? null,
          evidencePage: l.evidencePage ?? 1,
        })),
        sha256Hex,
        byteSize: Buffer.byteLength(payloadStr, 'utf8'),
      },
    );
    return reply.code(201).send(res);
  });

  app.get('/v1/invoices', { preHandler: [requireAuth] }, async (request, reply) => {
    const query = request.query as { clientId?: unknown };
    const clientId = assertUuidParam(query.clientId, 'clientId');
    const session = request.session!;
    const items = await deps.repo.listInvoices(session.tenantId, session.membershipId, clientId);
    return reply.code(200).send({ items });
  });

  app.get('/v1/purchase-orders', { preHandler: [requireAuth] }, async (request, reply) => {
    const query = request.query as { clientId?: unknown };
    const clientId = assertUuidParam(query.clientId, 'clientId');
    const session = request.session!;
    const items = await deps.repo.listPurchaseOrders(
      session.tenantId,
      session.membershipId,
      clientId,
    );
    return reply.code(200).send({ items });
  });

  app.get('/v1/vendors', { preHandler: [requireAuth] }, async (request, reply) => {
    const query = request.query as { clientId?: unknown };
    const clientId = assertUuidParam(query.clientId, 'clientId');
    const session = request.session!;
    const items = await deps.repo.listVendors(session.tenantId, session.membershipId, clientId);
    return reply.code(200).send({ items });
  });

  app.get('/v1/invoices/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    const params = request.params as { id?: unknown };
    const invoiceId = assertUuidParam(params.id, 'id');
    const session = request.session!;
    const detail = await deps.repo.getInvoiceDetail(session.tenantId, session.membershipId, invoiceId);
    if (!detail) {
      return reply.code(404).send({ error: 'INVOICE_NOT_FOUND' });
    }
    return reply.code(200).send(detail);
  });

  app.post('/v1/invoices/:id/decision', { preHandler: stepUpHandlers }, async (request, reply) => {
    const params = request.params as { id?: unknown };
    const invoiceId = assertUuidParam(params.id, 'id');
    const input = parseJsonBody(request.body, DecisionSchema);

    if (input.decision === 'override' && (!input.reason || input.reason.length < 5)) {
      return reply.code(400).send({ error: 'OVERRIDE_REQUIRES_REASON' });
    }

    const session = request.session!;
    try {
      const updated = await deps.repo.applyInvoiceDecision(
        session.tenantId,
        session.membershipId,
        session.userId,
        invoiceId,
        {
          decision: input.decision,
          expectedVersion: input.expectedVersion,
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
        },
      );
      return reply.code(200).send(updated);
    } catch (err) {
      if (err instanceof OptimisticLockConflictError) {
        return reply.code(409).send({ error: 'STALE_ROW_VERSION_CONFLICT' });
      }
      if (err instanceof ForbiddenError || (err instanceof Error && err.message === 'MAKER_CHECKER_VIOLATION')) {
        return reply.code(403).send({ error: 'MAKER_CHECKER_VIOLATION' });
      }
      throw err;
    }
  });

  app.get('/v1/invoices/:id/pdf', { preHandler: [requireAuth] }, async (request, reply) => {
    const params = request.params as { id?: unknown };
    const invoiceId = assertUuidParam(params.id, 'id');
    const session = request.session!;
    const info = await deps.repo.getInvoicePdfInfo(session.tenantId, session.membershipId, invoiceId);
    if (!info) {
      return reply.code(404).send({ error: 'PDF_NOT_FOUND' });
    }
    let buf: Buffer;
    try {
      buf = await deps.artifacts.getObject(info.objectKey);
    } catch {
      return reply.code(404).send({ error: 'PDF_NOT_FOUND' });
    }
    const safeFilename = info.filename.replace(/[\r\n\x00-\x1f"\\/]/g, '_');
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `inline; filename="${safeFilename}"`);
    return reply.send(buf);
  });

  app.patch('/v1/invoices/:id/lines', { preHandler: [requireAuth] }, async (request, reply) => {
    const params = request.params as { id?: unknown };
    const invoiceId = assertUuidParam(params.id, 'id');
    const body = parseJsonBody(
      request.body,
      z.object({
        lines: z.array(
          z.object({
            id: z.string().uuid(),
            quantity: z.string().regex(/^\d+(\.\d{1,6})?$/).optional(),
            unitPriceMinor: z.number().int().nonnegative().optional(),
            lineTotalMinor: z.number().int().nonnegative().optional(),
            uom: z.string().trim().min(1).max(32).optional(),
          }),
        ).min(1),
      }),
    );
    const session = request.session!;
    const res = await deps.repo.updateInvoiceLines(
      session.tenantId,
      session.membershipId,
      session.userId,
      invoiceId,
      body.lines.map((l) => ({
        id: l.id,
        ...(l.quantity !== undefined ? { quantity: l.quantity } : {}),
        ...(l.unitPriceMinor !== undefined ? { unitPriceMinor: l.unitPriceMinor } : {}),
        ...(l.lineTotalMinor !== undefined ? { lineTotalMinor: l.lineTotalMinor } : {}),
        ...(l.uom !== undefined ? { uom: l.uom } : {}),
      })),
    );
    return reply.code(200).send(res);
  });

  app.post('/v1/invoices/:id/reconcile', { preHandler: [requireAuth] }, async (request, reply) => {
    const params = request.params as { id?: unknown };
    const invoiceId = assertUuidParam(params.id, 'id');
    const session = request.session!;
    const res = await deps.repo.reReconcileInvoice(
      session.tenantId,
      session.membershipId,
      session.userId,
      invoiceId,
    );
    return reply.code(200).send(res);
  });

  app.post('/v1/invoices/bulk-approve', { preHandler: stepUpHandlers }, async (request, reply) => {
    const body = parseJsonBody(
      request.body,
      z.object({ invoiceIds: z.array(z.string().uuid()).min(1).max(100) }),
    );
    const session = request.session!;
    const res = await deps.repo.bulkApproveInvoices(
      session.tenantId,
      session.membershipId,
      session.userId,
      body.invoiceIds,
    );
    return reply.code(200).send(res);
  });

  app.get('/v1/invoices/export-csv', { preHandler: [requireAuth] }, async (request, reply) => {
    const query = request.query as { clientId?: unknown };
    const clientId = assertUuidParam(query.clientId, 'clientId');
    const session = request.session!;
    const csv = await deps.repo.exportApprovedInvoicesCsv(session.tenantId, session.membershipId, clientId);
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', 'attachment; filename="ledgermatch-approved-bills.csv"');
    return reply.send(csv);
  });

  app.post('/v1/invoices/:id/dispute-sent', { preHandler: [requireAuth] }, async (request, reply) => {
    const params = request.params as { id?: unknown };
    const invoiceId = assertUuidParam(params.id, 'id');
    const body = parseJsonBody(
      request.body,
      z.object({ note: z.string().trim().max(500).optional() }),
    );
    const session = request.session!;
    const res = await deps.repo.markDisputeSent(
      session.tenantId,
      session.membershipId,
      session.userId,
      invoiceId,
      body.note,
    );
    return reply.code(200).send(res);
  });

  app.post('/v1/clients', { preHandler: [requireAuth, requireRole(['owner', 'admin'])] }, async (request, reply) => {
    const body = parseJsonBody(
      request.body,
      z.object({
        legalName: z.string().trim().min(2).max(120).optional(),
        displayName: z.string().trim().min(2).max(120),
        defaultCurrency: z.string().trim().length(3).default('USD'),
      }),
    );
    const session = request.session!;
    const created = await deps.repo.createClient(session.tenantId, session.membershipId, {
      legalName: body.legalName ?? body.displayName,
      displayName: body.displayName,
      defaultCurrency: body.defaultCurrency ?? 'USD',
    });
    return reply.code(201).send(created);
  });

  app.get('/v1/policies', { preHandler: [requireAuth] }, async (request, reply) => {
    const query = request.query as { clientId?: unknown };
    const clientId = query.clientId ? assertUuidParam(query.clientId, 'clientId') : undefined;
    const session = request.session!;
    const data = await deps.repo.getPolicies(session.tenantId, session.membershipId, clientId);
    return reply.code(200).send(data);
  });

  app.put('/v1/policies', { preHandler: [requireAuth, requireRole(['owner', 'admin'])] }, async (request, reply) => {
    const body = parseJsonBody(
      request.body,
      z.object({
        clientId: z.string().uuid().nullable().optional(),
        maxPriceVarianceBps: z.number().int().min(0).max(5000),
        maxRoundingDeltaMinor: z.number().int().min(0).max(100_000).optional(),
        allowOverbillQty: z.boolean().optional(),
        allowShippingWithoutPo: z.boolean().default(false),
        maxShippingPctOfSubtotal: z.number().int().min(0).max(10000).default(1000),
        taxMode: z.enum(['none', 'any', 'rate']).optional(),
        expectedTaxRateBps: z.number().int().min(0).max(5000).nullable().optional(),
        taxToleranceMinor: z.number().int().min(0).max(100_000).optional(),
        autoApproveMatched: z.boolean().optional(),
        requireSecondApprover: z.boolean().optional(),
        uomAliases: z.array(z.object({ alias: z.string().min(1), canonicalUom: z.string().min(1) })).optional(),
      }),
    );
    const session = request.session!;
    const res = await deps.repo.updatePolicies(session.tenantId, session.membershipId, {
      maxPriceVarianceBps: body.maxPriceVarianceBps,
      allowShippingWithoutPo: body.allowShippingWithoutPo ?? false,
      maxShippingPctOfSubtotal: body.maxShippingPctOfSubtotal ?? 1000,
      ...(body.clientId !== undefined ? { clientId: body.clientId } : {}),
      ...(body.maxRoundingDeltaMinor !== undefined ? { maxRoundingDeltaMinor: body.maxRoundingDeltaMinor } : {}),
      ...(body.allowOverbillQty !== undefined ? { allowOverbillQty: body.allowOverbillQty } : {}),
      ...(body.taxMode !== undefined ? { taxMode: body.taxMode } : {}),
      ...(body.expectedTaxRateBps !== undefined ? { expectedTaxRateBps: body.expectedTaxRateBps } : {}),
      ...(body.taxToleranceMinor !== undefined ? { taxToleranceMinor: body.taxToleranceMinor } : {}),
      ...(body.autoApproveMatched !== undefined ? { autoApproveMatched: body.autoApproveMatched } : {}),
      ...(body.requireSecondApprover !== undefined ? { requireSecondApprover: body.requireSecondApprover } : {}),
      ...(body.uomAliases !== undefined ? { uomAliases: body.uomAliases } : {}),
    });
    return reply.code(200).send(res);
  });

  app.get('/v1/team', { preHandler: [requireAuth, requireRole(['owner', 'admin'])] }, async (request, reply) => {
    const session = request.session!;
    const members = await deps.repo.listTeamMembers(session.tenantId, session.membershipId);
    return reply.code(200).send({ members });
  });

  app.post('/v1/team', { preHandler: [requireAuth, requireRole(['owner', 'admin'])] }, async (request, reply) => {
    const body = parseJsonBody(
      request.body,
      z.object({
        email: z.string().trim().email().max(254),
        fullName: z.string().trim().min(2).max(120),
        role: z.enum(['owner', 'admin', 'bookkeeper', 'reviewer', 'read_only']),
      }),
    );
    const session = request.session!;

    if (deps.pool) {
      const existsRes = await deps.pool.query<{ auth_email_exists: boolean }>(
        `SELECT auth_email_exists($1)`,
        [body.email],
      );
      if (existsRes.rows[0]?.auth_email_exists) {
        return reply.code(409).send({ error: 'EMAIL_ALREADY_EXISTS' });
      }
    }

    const invited = await deps.repo.inviteTeamMember(session.tenantId, session.membershipId, session.role, {
      email: body.email,
      fullName: body.fullName,
      role: body.role,
    });

    if (deps.pool && deps.emailProvider) {
      const resetToken = randomBytes(32).toString('base64url');
      const resetHash = createHash('sha256').update(resetToken, 'utf8').digest();
      await deps.pool.query(
        `SELECT auth_create_password_reset($1, $2, $3, $4)`,
        [session.tenantId, invited.membershipId, resetHash, new Date(Date.now() + 7 * 24 * 3600_000)],
      );
      await deps.emailProvider.send({
        to: invited.email,
        subject: 'You were invited to LedgerMatch AI',
        text: `Accept your invite and set your password using reset token: ${resetToken}`,
        token: resetToken,
      });
    }

    return reply.code(201).send(invited);
  });

  app.patch('/v1/team/:membershipId', { preHandler: [requireAuth, requireRole(['owner', 'admin'])] }, async (request, reply) => {
    const params = request.params as { membershipId?: unknown };
    const targetId = assertUuidParam(params.membershipId, 'membershipId');
    const body = parseJsonBody(
      request.body,
      z.object({
        role: z.enum(['owner', 'admin', 'bookkeeper', 'reviewer', 'read_only']).optional(),
        status: z.enum(['active', 'disabled']).optional(),
      }),
    );
    const session = request.session!;
    const res = await deps.repo.updateTeamMember(
      session.tenantId,
      session.membershipId,
      targetId,
      {
        ...(body.role !== undefined ? { role: body.role } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
      },
      session.role,
    );
    return reply.code(200).send(res);
  });
}
