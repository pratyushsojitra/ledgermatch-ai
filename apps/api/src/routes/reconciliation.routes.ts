import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  parseCsvRecords,
  type AiExtractorPort,
  type ReconciliationRepositoryPort,
} from '@ledgermatch/application';
import {
  extractAndClassifyPdf,
  OptimisticLockConflictError,
  validateUploadBuffer,
} from '@ledgermatch/infrastructure';
import { assertUuidParam, makeRequireAuth } from '../plugins/auth-guard.js';

function parseJsonBody<T>(raw: unknown, schema: z.ZodSchema<T>): T {
  const buf = Buffer.isBuffer(raw) ? raw.toString('utf8') : JSON.stringify(raw ?? {});
  return schema.parse(JSON.parse(buf || '{}'));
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
    repo: ReconciliationRepositoryPort;
    extractor: AiExtractorPort;
    jwtSecret: string;
  },
) {
  const requireAuth = makeRequireAuth(deps.jwtSecret);

  app.post('/v1/imports/purchase-orders-csv', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseJsonBody(
      request.body,
      z.object({ clientId: z.string().uuid(), csvText: z.string().min(5).max(500_000) }),
    );
    const records = parseCsvRecords(body.csvText);
    if (records.length === 0) {
      return reply.code(400).send({ error: 'EMPTY_CSV' });
    }
    const rows = records.map((r, idx) => ({
      poNumber: r['po_number'] || r['ponumber'] || '',
      vendorName: r['vendor_name'] || r['vendor'] || '',
      currency: (r['currency'] || 'USD').toUpperCase(),
      lineNo: Number(r['line_no'] || r['lineno'] || idx + 1),
      itemCode: r['item_code'] || r['sku'] || null,
      description: r['description'] || 'PO Line',
      orderedQty: r['ordered_qty'] || r['qty'] || '0',
      uom: r['uom'] || 'each',
      unitPriceMinor: Math.round(Number(r['unit_price'] || '0') * 100),
    }));
    const session = request.session!;
    const res = await deps.repo.importPurchaseOrders(
      session.tenantId,
      session.membershipId,
      body.clientId,
      rows,
    );
    return reply.code(201).send(res);
  });

  app.post('/v1/imports/receipts-csv', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseJsonBody(
      request.body,
      z.object({ clientId: z.string().uuid(), csvText: z.string().min(5).max(500_000) }),
    );
    const records = parseCsvRecords(body.csvText);
    if (records.length === 0) {
      return reply.code(400).send({ error: 'EMPTY_CSV' });
    }
    const rows = records.map((r, idx) => ({
      receiptNumber: r['receipt_number'] || r['grn'] || `GRN-${idx + 1}`,
      poNumber: r['po_number'] || r['ponumber'] || '',
      vendorName: r['vendor_name'] || r['vendor'] || '',
      lineNo: Number(r['line_no'] || r['lineno'] || 1),
      receivedQty: r['received_qty'] || r['qty'] || '0',
      acceptedQty: r['accepted_qty'] || r['received_qty'] || r['qty'] || '0',
      uom: r['uom'] || 'each',
    }));
    const session = request.session!;
    const res = await deps.repo.importReceipts(
      session.tenantId,
      session.membershipId,
      body.clientId,
      rows,
    );
    return reply.code(201).send(res);
  });

  app.post('/v1/invoices/upload-pdf', { preHandler: [requireAuth] }, async (request, reply) => {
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

    const { pages } = await extractAndClassifyPdf(buffer);
    const keptPages = pages.filter((p) => !p.skipped);
    const { data, meta } = await deps.extractor.extractFromText({
      pages: keptPages.map((p) => ({ pageNumber: p.pageNumber, text: p.text })),
      idempotencyKey: guard.sha256Hex,
    });

    const session = request.session!;
    const result = await deps.repo.ingestAndReconcileInvoice(
      session.tenantId,
      session.membershipId,
      clientId,
      {
        filename: file.filename,
        sha256Hex: guard.sha256Hex,
        byteSize: buffer.length,
        vendorName: data.vendorName ?? 'Unknown Vendor',
        invoiceNumber: data.invoiceNumber ?? `PDF-${guard.sha256Hex.slice(0, 8)}`,
        invoiceDate: data.invoiceDate ?? new Date().toISOString().slice(0, 10),
        currency: data.currency ?? 'USD',
        poNumber: data.poReferences[0] ?? null,
        subtotalMinor: data.subtotalMinor ?? data.totalMinor ?? 0,
        taxMinor: data.taxMinor ?? 0,
        shippingMinor: 0,
        discountMinor: 0,
        totalMinor: data.totalMinor ?? data.subtotalMinor ?? 0,
        lines: data.lineItems.map((l, idx) => ({
          lineNo: idx + 1,
          itemCode: l.itemCode,
          description: l.description,
          quantity: l.quantity ?? '1',
          uom: l.uom ?? 'each',
          unitPriceMinor: l.unitPriceMinor ?? 0,
          lineTotalMinor: l.lineTotalMinor ?? 0,
          evidencePage: l.page,
        })),
      },
    );

    return reply.code(201).send({
      ...result,
      skippedTermsPages: pages.filter((p) => p.skipped).map((p) => p.pageNumber),
      extractionMeta: meta,
    });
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

  app.post('/v1/invoices/reconcile', { preHandler: [requireAuth] }, async (request, reply) => {
    const input = parseJsonBody(request.body, ReconcileInvoiceSchema);
    const session = request.session!;
    const payloadStr = JSON.stringify(input);
    const sha256Hex = createHash('sha256').update(payloadStr).digest('hex');

    const res = await deps.repo.ingestAndReconcileInvoice(
      session.tenantId,
      session.membershipId,
      input.clientId,
      {
        ...input,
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

  app.post('/v1/invoices/:id/decision', { preHandler: [requireAuth] }, async (request, reply) => {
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
      throw err;
    }
  });
}
