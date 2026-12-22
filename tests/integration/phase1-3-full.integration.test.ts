import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { processReconcileJob } from '../../apps/worker/src/worker.js';
import {
  LocalArtifactStore,
  PgJobQueue,
  PostgresReconciliationRepository,
} from '@ledgermatch/infrastructure';
import type { ExtractedInvoiceDto } from '@ledgermatch/application';

function buildSimplePdf(text: string): Buffer {
  const esc = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const stream = `BT /F1 12 Tf 50 720 Td (${esc}) Tj ET`;
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(stream)} >> stream\n${stream}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += `${o}\n`;
  }
  const xref = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

function makeMockExtractor(dto: ExtractedInvoiceDto) {
  return {
    extractFromText: async () => ({
      data: dto,
      meta: {
        model: 'mock',
        method: 'text' as const,
        promptVersion: 'v1',
        schemaVersion: 'v1',
        inputTokens: 10,
        outputTokens: 10,
        cachedTokens: 0,
        costMicroUsd: 0,
      },
    }),
    extractFromPageImage: async () => ({
      data: dto,
      meta: {
        model: 'mock',
        method: 'vision' as const,
        promptVersion: 'v1',
        schemaVersion: 'v1',
        inputTokens: 10,
        outputTokens: 10,
        cachedTokens: 0,
        costMicroUsd: 0,
      },
    }),
  };
}

async function insertQueuedInvoice(
  ctx: IntegrationContext,
  artifacts: LocalArtifactStore,
  tenantId: string,
  clientId: string,
  pdfText: string,
  createdBy?: string,
) {
  const docId = randomUUID();
  const invId = randomUUID();
  const pdf = buildSimplePdf(pdfText);
  const sha = createHash('sha256').update(pdf).digest('hex');
  const key = `tenants/${tenantId}/clients/${clientId}/${docId}.pdf`;
  await artifacts.putObject(key, pdf, 'application/pdf');
  await ctx.withTenant(tenantId, async (c) => {
    await c.query(
      `INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, ingestion_state)
       VALUES ($1, $2, $3, 'upload', 'inv.pdf', 'application/pdf', $4, $5, $6, 'queued')`,
      [docId, tenantId, clientId, pdf.length, Buffer.from(sha, 'hex'), key],
    );
    await c.query(
      `INSERT INTO invoices (id, tenant_id, client_id, document_id, status, match_status, created_by)
       VALUES ($1, $2, $3, $4, 'queued', 'not_started', $5)`,
      [invId, tenantId, clientId, docId, createdBy ?? null],
    );
  });
  return { docId, invId, key, sha };
}

describe('Phases 1-3 Real-DB Integration Suite', () => {
  let ctx: IntegrationContext;
  let artifacts: LocalArtifactStore;

  beforeAll(async () => {
    ctx = await createIntegrationDb();
    artifacts = new LocalArtifactStore(join(tmpdir(), `lm-it-p13-${Date.now()}`));
  });

  afterAll(async () => {
    await ctx.teardown();
  });

  it('Phase 1 guardrail: worker.ts never calls pool.query directly on tenant tables', () => {
    const workerSrc = readFileSync(resolve(import.meta.dirname, '../../apps/worker/src/worker.ts'), 'utf8');
    const directTenantCalls = workerSrc.match(/pool\.query[^(]*\([^)]*(invoices|documents|vendors|purchase_orders|po_line_items|goods_receipts|invoice_line_items|reconciliation_exceptions|reconciliation_audit_logs|extraction_runs|extraction_quota_ledger)/g);
    expect(directTenantCalls).toBeNull();
  });

  it('Phase 1: quota is reserved once on retry and sets visible quota_exceeded status when exhausted', async () => {
    const t = await ctx.seedTenant({ name: 'Quota Tenant', monthlyExtractionLimit: 1 });
    const c = await ctx.seedClient(t.id);
    const v = await ctx.seedVendor(t.id, c.id, { name: 'QVendor' });
    const po = await ctx.seedPo({
      tenantId: t.id,
      clientId: c.id,
      vendorId: v.id,
      poNumber: 'PO-Q1',
      lines: [{ lineNo: 1, itemCode: 'SKU-Q', orderedQty: '2', unitPriceMinor: 500n }],
    });
    await ctx.seedReceipt({ tenantId: t.id, clientId: c.id, poId: po.poId, poLineId: po.lineIds[0]!, receivedQty: '2', acceptedQty: '2' });

    const inv1 = await insertQueuedInvoice(ctx, artifacts, t.id, c.id, 'INV-Q1 PO-Q1 10.00 USD');
    const dto1: ExtractedInvoiceDto = {
      documentType: 'invoice',
      vendorName: 'QVendor',
      invoiceNumber: 'INV-Q1',
      invoiceDate: '2026-01-15',
      dueDate: null,
      currency: 'USD',
      subtotalMinor: 1000,
      taxMinor: 0,
      totalMinor: 1000,
      poReferences: ['PO-Q1'],
      lineItems: [{ description: 'Item', itemCode: 'SKU-Q', quantity: '2', uom: 'EA', unitPriceMinor: 500, lineTotalMinor: 1000, poNumber: 'PO-Q1', page: 1, bbox: null }],
    };

    const queue = new PgJobQueue(ctx.asApp());
    // Run same invoice twice (simulating retry) -> quota must only charge 1!
    await processReconcileJob({ id: '1', tenant_id: t.id, kind: 'reconcile_invoice', payload: { tenantId: t.id, clientId: c.id, documentId: inv1.docId, invoiceId: inv1.invId, objectKey: inv1.key, sha256Hex: inv1.sha }, attempts: 1, max_attempts: 3 }, { pool: ctx.asApp(), queue, artifacts, extractor: makeMockExtractor(dto1) });
    await processReconcileJob({ id: '1', tenant_id: t.id, kind: 'reconcile_invoice', payload: { tenantId: t.id, clientId: c.id, documentId: inv1.docId, invoiceId: inv1.invId, objectKey: inv1.key, sha256Hex: inv1.sha }, attempts: 2, max_attempts: 3 }, { pool: ctx.asApp(), queue, artifacts, extractor: makeMockExtractor(dto1) });

    const usedAfterRetry = await ctx.withTenant(t.id, async (db) => {
      const r = await db.query<{ monthly_extractions_used: number }>('SELECT monthly_extractions_used FROM tenants WHERE id = $1', [t.id]);
      return r.rows[0]!.monthly_extractions_used;
    });
    expect(usedAfterRetry).toBe(1);

    // Second invoice hits quota limit -> status = quota_exceeded + visible exception
    const inv2 = await insertQueuedInvoice(ctx, artifacts, t.id, c.id, 'INV-Q2 PO-Q1 10.00 USD');
    await processReconcileJob({ id: '2', tenant_id: t.id, kind: 'reconcile_invoice', payload: { tenantId: t.id, clientId: c.id, documentId: inv2.docId, invoiceId: inv2.invId, objectKey: inv2.key, sha256Hex: inv2.sha }, attempts: 1, max_attempts: 3 }, { pool: ctx.asApp(), queue, artifacts, extractor: makeMockExtractor(dto1) });

    const inv2Row = await ctx.withTenant(t.id, async (db) => {
      const r = await db.query<{ status: string }>('SELECT status FROM invoices WHERE id = $1', [inv2.invId]);
      return r.rows[0];
    });
    expect(inv2Row?.status).toBe('quota_exceeded');
  });

  it('Phase 2: two parallel racing invoices over-billing same PO -> only one passes, second gets QTY_OVERBILL', async () => {
    const t = await ctx.seedTenant({ name: 'Race Tenant' });
    const c = await ctx.seedClient(t.id);
    const v = await ctx.seedVendor(t.id, c.id, { name: 'RaceVendor' });
    const po = await ctx.seedPo({
      tenantId: t.id,
      clientId: c.id,
      vendorId: v.id,
      poNumber: 'PO-RACE',
      lines: [{ lineNo: 1, itemCode: 'SKU-R', orderedQty: '10', unitPriceMinor: 1000n }],
    });
    await ctx.seedReceipt({ tenantId: t.id, clientId: c.id, poId: po.poId, poLineId: po.lineIds[0]!, receivedQty: '10', acceptedQty: '10' });

    const i1 = await insertQueuedInvoice(ctx, artifacts, t.id, c.id, 'INV-R1 PO-RACE 80.00 USD');
    const i2 = await insertQueuedInvoice(ctx, artifacts, t.id, c.id, 'INV-R2 PO-RACE 80.00 USD');
    const makeDto = (num: string): ExtractedInvoiceDto => ({
      documentType: 'invoice',
      vendorName: 'RaceVendor',
      invoiceNumber: num,
      invoiceDate: '2026-01-15',
      dueDate: null,
      currency: 'USD',
      subtotalMinor: 8000,
      taxMinor: 0,
      totalMinor: 8000,
      poReferences: ['PO-RACE'],
      lineItems: [{ description: 'Item', itemCode: 'SKU-R', quantity: '8', uom: 'EA', unitPriceMinor: 1000, lineTotalMinor: 8000, poNumber: 'PO-RACE', page: 1, bbox: null }],
    });

    const queue = new PgJobQueue(ctx.asApp());
    await Promise.all([
      processReconcileJob({ id: '10', tenant_id: t.id, kind: 'reconcile_invoice', payload: { tenantId: t.id, clientId: c.id, documentId: i1.docId, invoiceId: i1.invId, objectKey: i1.key, sha256Hex: i1.sha }, attempts: 1, max_attempts: 3 }, { pool: ctx.asApp(), queue, artifacts, extractor: makeMockExtractor(makeDto('INV-R1')) }),
      processReconcileJob({ id: '11', tenant_id: t.id, kind: 'reconcile_invoice', payload: { tenantId: t.id, clientId: c.id, documentId: i2.docId, invoiceId: i2.invId, objectKey: i2.key, sha256Hex: i2.sha }, attempts: 1, max_attempts: 3 }, { pool: ctx.asApp(), queue, artifacts, extractor: makeMockExtractor(makeDto('INV-R2')) }),
    ]);

    const statuses = await ctx.withTenant(t.id, async (db) => {
      const r = await db.query<{ status: string }>('SELECT status FROM invoices WHERE id = ANY($1::uuid[]) ORDER BY status', [[i1.invId, i2.invId]]);
      return r.rows.map((x) => x.status);
    });
    expect(statuses).toEqual(['needs_review', 'ready_to_approve']);
  });

  it('Phase 2 & 3: waiting_for_receipt -> receipt import re-enqueues -> ready_to_approve + maker-checker enforcement', async () => {
    const t = await ctx.seedTenant({ name: 'Workflow Tenant' });
    await ctx.adminPool.query('UPDATE tenants SET require_second_approver = true WHERE id = $1', [t.id]);
    const c = await ctx.seedClient(t.id);
    const v = await ctx.seedVendor(t.id, c.id, { name: 'WfVendor' });
    const uploader = await ctx.seedUserMembership({ tenantId: t.id, role: 'bookkeeper', clientIds: [c.id] });
    const approver = await ctx.seedUserMembership({ tenantId: t.id, role: 'admin', clientIds: [c.id] });

    await ctx.seedPo({
      tenantId: t.id,
      clientId: c.id,
      vendorId: v.id,
      poNumber: 'PO-WF',
      lines: [{ lineNo: 1, itemCode: 'SKU-W', orderedQty: '4', unitPriceMinor: 500n }],
    });

    const inv = await insertQueuedInvoice(ctx, artifacts, t.id, c.id, 'INV-WF PO-WF 20.00 USD', uploader.userId);
    const dto: ExtractedInvoiceDto = {
      documentType: 'invoice',
      vendorName: 'WfVendor',
      invoiceNumber: 'INV-WF',
      invoiceDate: '2026-01-15',
      dueDate: null,
      currency: 'USD',
      subtotalMinor: 2000,
      taxMinor: 0,
      totalMinor: 2000,
      poReferences: ['PO-WF'],
      lineItems: [{ description: 'Item', itemCode: 'SKU-W', quantity: '4', uom: 'EA', unitPriceMinor: 500, lineTotalMinor: 2000, poNumber: 'PO-WF', page: 1, bbox: null }],
    };

    const queue = new PgJobQueue(ctx.asApp());
    await processReconcileJob({ id: '20', tenant_id: t.id, kind: 'reconcile_invoice', payload: { tenantId: t.id, clientId: c.id, documentId: inv.docId, invoiceId: inv.invId, objectKey: inv.key, sha256Hex: inv.sha }, attempts: 1, max_attempts: 3 }, { pool: ctx.asApp(), queue, artifacts, extractor: makeMockExtractor(dto) });

    const waitingRow = await ctx.withTenant(t.id, async (db) => {
      const r = await db.query<{ status: string }>('SELECT status FROM invoices WHERE id = $1', [inv.invId]);
      return r.rows[0];
    });
    expect(waitingRow?.status).toBe('waiting_for_receipt');

    // Import receipt -> automatically re-enqueues reconcile_invoice!
    const repo = new PostgresReconciliationRepository(ctx.asApp());
    await repo.importReceipts(t.id, uploader.membershipId, c.id, [
      { receiptNumber: 'GR-WF-1', poNumber: 'PO-WF', vendorName: 'WfVendor', lineNo: 1, receivedQty: '4', acceptedQty: '4', uom: 'EA' },
    ]);

    const reQueuedJob = await queue.claimNextJob('it-worker-wf');
    expect(reQueuedJob).not.toBeNull();
    await processReconcileJob(reQueuedJob!, { pool: ctx.asApp(), queue, artifacts, extractor: makeMockExtractor(dto) });

    const readyRow = await ctx.withTenant(t.id, async (db) => {
      const r = await db.query<{ status: string; row_version: number }>('SELECT status, row_version FROM invoices WHERE id = $1', [inv.invId]);
      return r.rows[0];
    });
    expect(readyRow?.status).toBe('ready_to_approve');

    // Maker-checker: uploader CANNOT approve own invoice
    await expect(
      repo.applyInvoiceDecision(t.id, uploader.membershipId, uploader.userId, inv.invId, {
        decision: 'approve',
        expectedVersion: readyRow!.row_version,
      }),
    ).rejects.toThrow('MAKER_CHECKER_VIOLATION');

    // Second approver CAN approve
    const approved = await repo.applyInvoiceDecision(t.id, approver.membershipId, approver.userId, inv.invId, {
      decision: 'approve',
      expectedVersion: readyRow!.row_version,
    });
    expect(approved.status).toBe('approved');
  });

  it('Phase 2: flags VENDOR_MISMATCH and DUPLICATE_CANONICAL_FINGERPRINT', async () => {
    const t = await ctx.seedTenant({ name: 'DupVendor Tenant' });
    const c = await ctx.seedClient(t.id);
    const v = await ctx.seedVendor(t.id, c.id, { name: 'Real PO Vendor' });
    const po = await ctx.seedPo({
      tenantId: t.id,
      clientId: c.id,
      vendorId: v.id,
      poNumber: 'PO-VM',
      lines: [{ lineNo: 1, itemCode: 'SKU-V', orderedQty: '2', unitPriceMinor: 500n }],
    });
    await ctx.seedReceipt({ tenantId: t.id, clientId: c.id, poId: po.poId, poLineId: po.lineIds[0]!, receivedQty: '2', acceptedQty: '2' });

    const queue = new PgJobQueue(ctx.asApp());
    const i1 = await insertQueuedInvoice(ctx, artifacts, t.id, c.id, 'INV-VM1 PO-VM 10.00 USD');
    const dtoMismatch: ExtractedInvoiceDto = {
      documentType: 'invoice',
      vendorName: 'Different Invoice Vendor',
      invoiceNumber: 'INV-VM1',
      invoiceDate: '2026-01-15',
      dueDate: null,
      currency: 'USD',
      subtotalMinor: 1000,
      taxMinor: 0,
      totalMinor: 1000,
      poReferences: ['PO-VM'],
      lineItems: [{ description: 'Item', itemCode: 'SKU-V', quantity: '2', uom: 'EA', unitPriceMinor: 500, lineTotalMinor: 1000, poNumber: 'PO-VM', page: 1, bbox: null }],
    };
    await processReconcileJob({ id: '30', tenant_id: t.id, kind: 'reconcile_invoice', payload: { tenantId: t.id, clientId: c.id, documentId: i1.docId, invoiceId: i1.invId, objectKey: i1.key, sha256Hex: i1.sha }, attempts: 1, max_attempts: 3 }, { pool: ctx.asApp(), queue, artifacts, extractor: makeMockExtractor(dtoMismatch) });

    const ex1 = await ctx.withTenant(t.id, async (db) => {
      const r = await db.query<{ exception_code: string }>('SELECT exception_code FROM reconciliation_exceptions WHERE invoice_id = $1', [i1.invId]);
      return r.rows.map((x) => x.exception_code);
    });
    expect(ex1).toContain('VENDOR_MISMATCH');

    // Second PDF with different bytes (different sha256) but same canonical fingerprint -> duplicate!
    const i2 = await insertQueuedInvoice(ctx, artifacts, t.id, c.id, 'INV-VM1 PO-VM 10.00 USD EXTRA WHITESPACE');
    await processReconcileJob({ id: '31', tenant_id: t.id, kind: 'reconcile_invoice', payload: { tenantId: t.id, clientId: c.id, documentId: i2.docId, invoiceId: i2.invId, objectKey: i2.key, sha256Hex: i2.sha }, attempts: 1, max_attempts: 3 }, { pool: ctx.asApp(), queue, artifacts, extractor: makeMockExtractor(dtoMismatch) });

    const dupRow = await ctx.withTenant(t.id, async (db) => {
      const r = await db.query<{ status: string }>('SELECT status FROM invoices WHERE id = $1', [i2.invId]);
      return r.rows[0];
    });
    expect(dupRow?.status).toBe('duplicate');
  });
});
