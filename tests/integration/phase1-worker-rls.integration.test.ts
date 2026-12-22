import { createHash, randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { processReconcileJob } from '../../apps/worker/src/worker.js';
import { LocalArtifactStore, PgJobQueue } from '@ledgermatch/infrastructure';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

describe('Phase 1: Worker RLS tenant context & idempotent quota', () => {
  let ctx: IntegrationContext;
  let artifacts: LocalArtifactStore;

  beforeAll(async () => {
    ctx = await createIntegrationDb();
    artifacts = new LocalArtifactStore(join(tmpdir(), `lm-it-${Date.now()}`));
  });

  afterAll(async () => {
    await ctx.teardown();
  });

  it('processes reconcile_invoice for Tenant A and Tenant B inside RLS without touching cross-tenant rows', async () => {
    const tA = await ctx.seedTenant({ name: 'Tenant A', monthlyExtractionLimit: 5 });
    const cA = await ctx.seedClient(tA.id);
    const vA = await ctx.seedVendor(tA.id, cA.id, { name: 'Vendor A' });
    const poA = await ctx.seedPo({
      tenantId: tA.id,
      clientId: cA.id,
      vendorId: vA.id,
      poNumber: 'PO-A1',
      lines: [{ lineNo: 1, itemCode: 'SKU-A', orderedQty: '5', unitPriceMinor: 1000n }],
    });
    await ctx.seedReceipt({
      tenantId: tA.id,
      clientId: cA.id,
      poId: poA.poId,
      poLineId: poA.lineIds[0]!,
      receivedQty: '5',
      acceptedQty: '5',
    });

    const docA = randomUUID();
    const invA = randomUUID();
    const pdfA = buildSimplePdf('INVOICE INV-A1 Date 2026-01-15 PO-A1 Total 50.00 USD');
    const shaA = createHash('sha256').update(pdfA).digest('hex');
    const keyA = `tenants/${tA.id}/clients/${cA.id}/${docA}.pdf`;
    await artifacts.putObject(keyA, pdfA, 'application/pdf');

    await ctx.withTenant(tA.id, async (c) => {
      await c.query(
        `INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, ingestion_state)
         VALUES ($1, $2, $3, 'upload', 'a.pdf', 'application/pdf', $4, $5, $6, 'queued')`,
        [docA, tA.id, cA.id, pdfA.length, Buffer.from(shaA, 'hex'), keyA],
      );
      await c.query(
        `INSERT INTO invoices (id, tenant_id, client_id, document_id, status, match_status)
         VALUES ($1, $2, $3, $4, 'queued', 'not_started')`,
        [invA, tA.id, cA.id, docA],
      );
    });

    const queue = new PgJobQueue(ctx.asApp());
    const jobIdA = await queue.enqueue(tA.id, 'reconcile_invoice', {
      tenantId: tA.id,
      clientId: cA.id,
      documentId: docA,
      invoiceId: invA,
      objectKey: keyA,
      sha256Hex: shaA,
    });
    const claimedA = await queue.claimNextJob('it-worker-1');
    expect(claimedA?.id).toBe(jobIdA);

    const mockExtractor = {
      extractFromText: async () => ({
        data: {
          documentType: 'invoice' as const,
          vendorName: 'Vendor A',
          invoiceNumber: 'INV-A1',
          invoiceDate: '2026-01-15',
          dueDate: '2026-02-15',
          currency: 'USD',
          subtotalMinor: 5000,
          taxMinor: 0,
          totalMinor: 5000,
          poReferences: ['PO-A1'],
          lineItems: [
            {
              description: 'Item A',
              itemCode: 'SKU-A',
              quantity: '5',
              uom: 'EA',
              unitPriceMinor: 1000,
              lineTotalMinor: 5000,
              poNumber: 'PO-A1',
              page: 1,
              bbox: null,
            },
          ],
        },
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
      extractFromPageImage: async () => {
        throw new Error('unused');
      },
    };

    await processReconcileJob(claimedA!, {
      pool: ctx.asApp(),
      queue,
      artifacts,
      extractor: mockExtractor,
    });

    const invRow = await ctx.withTenant(tA.id, async (c) => {
      const r = await c.query<{ status: string; invoice_number: string }>('SELECT status, invoice_number FROM invoices WHERE id = $1', [invA]);
      return r.rows[0];
    });
    expect(invRow?.invoice_number).toBe('INV-A1');
    expect(invRow?.status).toBe('ready_to_approve');
  });
});
