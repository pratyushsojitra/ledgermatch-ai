import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it, expect, beforeAll, afterAll, vi, afterEach } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { processReconcileJob } from '../../apps/worker/src/worker.js';
import { LocalArtifactStore, OpenAiInvoiceExtractor, PgJobQueue } from '@ledgermatch/infrastructure';

const require = createRequire(import.meta.url);
const { createCanvas } = require(resolve(import.meta.dirname, '../../packages/infrastructure/node_modules/@napi-rs/canvas')) as typeof import('@napi-rs/canvas');

function buildTextPdf(text: string): Buffer {
  const esc = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const stream = `BT /F1 12 Tf 50 720 Td (${esc}) Tj ET`;
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(stream)} >> stream\n${stream}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];
  return assemblePdf(objs);
}

function buildScannedImagePdf(): Buffer {
  const canvas = createCanvas(200, 100);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 200, 100);
  ctx.fillStyle = '#000000';
  ctx.font = '14px sans-serif';
  ctx.fillText('INVOICE SCN-100 $10.00', 10, 50);
  const jpeg = canvas.toBuffer('image/jpeg', 80);

  const imgStreamHeader = `4 0 obj << /Type /XObject /Subtype /Image /Width 200 /Height 100 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >> stream\n`;
  const contentStream = 'q 200 0 0 100 50 600 cm /Im0 Do Q';

  const parts: Buffer[] = [];
  const offsets: number[] = [];
  let len = 0;
  const push = (b: Buffer | string) => {
    const buf = typeof b === 'string' ? Buffer.from(b, 'latin1') : b;
    parts.push(buf);
    len += buf.length;
  };
  const pushObj = (idx: number, body: Buffer | string) => {
    offsets[idx] = len;
    push(body);
    push('\n');
  };

  push('%PDF-1.4\n');
  pushObj(1, '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj');
  pushObj(2, '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj');
  pushObj(3, '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >> endobj');
  pushObj(4, Buffer.concat([Buffer.from(imgStreamHeader, 'latin1'), jpeg, Buffer.from('\nendstream endobj', 'latin1')]));
  pushObj(5, `5 0 obj << /Length ${contentStream.length} >> stream\n${contentStream}\nendstream endobj`);

  const xrefPos = len;
  push(`xref\n0 6\n0000000000 65535 f \n`);
  for (let i = 1; i <= 5; i++) {
    push(`${String(offsets[i]!).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  return Buffer.concat(parts);
}

function assemblePdf(objs: string[]): Buffer {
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

describe('Phase 4: Scanned PDF rasterization & vision vs text extraction runs', () => {
  let ctx: IntegrationContext;
  let artifacts: LocalArtifactStore;

  beforeAll(async () => {
    ctx = await createIntegrationDb();
    artifacts = new LocalArtifactStore(join(tmpdir(), `lm-it-p4-${Date.now()}`));
  });

  afterAll(async () => {
    await ctx.teardown();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('routes text PDFs to method=text and image-only scanned PDFs through pdfjs+canvas rasterizer to method=vision', async () => {
    const t = await ctx.seedTenant({ name: 'Vision Tenant' });
    const c = await ctx.seedClient(t.id);
    const v = await ctx.seedVendor(t.id, c.id, { name: 'ScanVendor' });
    const po = await ctx.seedPo({
      tenantId: t.id,
      clientId: c.id,
      vendorId: v.id,
      poNumber: 'PO-VIS',
      lines: [{ lineNo: 1, itemCode: 'SKU-V', orderedQty: '1', unitPriceMinor: 1000n }],
    });
    await ctx.seedReceipt({ tenantId: t.id, clientId: c.id, poId: po.poId, poLineId: po.lineIds[0]!, receivedQty: '1', acceptedQty: '1' });

    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const bodyStr = String(init?.body ?? '');
      const isVision = bodyStr.includes('image_url');
      const invNum = isVision ? 'SCN-100' : 'TXT-100';
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  documentType: 'invoice',
                  vendorName: 'ScanVendor',
                  invoiceNumber: invNum,
                  invoiceDate: '2026-01-15',
                  dueDate: null,
                  currency: 'USD',
                  subtotalMinor: 1000,
                  taxMinor: 0,
                  totalMinor: 1000,
                  poReferences: ['PO-VIS'],
                  lineItems: [
                    {
                      description: 'Item',
                      itemCode: 'SKU-V',
                      quantity: '1',
                      uom: 'EA',
                      unitPriceMinor: 1000,
                      lineTotalMinor: 1000,
                      poNumber: 'PO-VIS',
                      page: 1,
                      bbox: null,
                    },
                  ],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 50, completion_tokens: 20 },
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const extractor = new OpenAiInvoiceExtractor({ apiKey: 'sk-live-mock', model: 'gpt-test' });
    const queue = new PgJobQueue(ctx.asApp());

    // 1. Text PDF -> method='text'
    const docTxt = randomUUID();
    const invTxt = randomUUID();
    const pdfTxt = buildTextPdf('INVOICE TXT-100 PO-VIS Total 10.00 USD');
    const shaTxt = createHash('sha256').update(pdfTxt).digest('hex');
    const keyTxt = `tenants/${t.id}/clients/${c.id}/${docTxt}.pdf`;
    await artifacts.putObject(keyTxt, pdfTxt, 'application/pdf');
    await ctx.withTenant(t.id, async (db) => {
      await db.query(`INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, ingestion_state) VALUES ($1,$2,$3,'upload','t.pdf','application/pdf',$4,$5,$6,'queued')`, [docTxt, t.id, c.id, pdfTxt.length, Buffer.from(shaTxt, 'hex'), keyTxt]);
      await db.query(`INSERT INTO invoices (id, tenant_id, client_id, document_id, status, match_status) VALUES ($1,$2,$3,$4,'queued','not_started')`, [invTxt, t.id, c.id, docTxt]);
    });
    await processReconcileJob({ id: '1', tenant_id: t.id, kind: 'reconcile_invoice', payload: { tenantId: t.id, clientId: c.id, documentId: docTxt, invoiceId: invTxt, objectKey: keyTxt, sha256Hex: shaTxt }, attempts: 1, max_attempts: 3 }, { pool: ctx.asApp(), queue, artifacts, extractor });

    // 2. Scanned image-only PDF -> real pdfjs+canvas rasterizer -> extractFromPageImage -> method='vision'
    const docScn = randomUUID();
    const invScn = randomUUID();
    const pdfScn = buildScannedImagePdf();
    const shaScn = createHash('sha256').update(pdfScn).digest('hex');
    const keyScn = `tenants/${t.id}/clients/${c.id}/${docScn}.pdf`;
    await artifacts.putObject(keyScn, pdfScn, 'application/pdf');
    await ctx.withTenant(t.id, async (db) => {
      await db.query(`INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, ingestion_state) VALUES ($1,$2,$3,'upload','s.pdf','application/pdf',$4,$5,$6,'queued')`, [docScn, t.id, c.id, pdfScn.length, Buffer.from(shaScn, 'hex'), keyScn]);
      await db.query(`INSERT INTO invoices (id, tenant_id, client_id, document_id, status, match_status) VALUES ($1,$2,$3,$4,'queued','not_started')`, [invScn, t.id, c.id, docScn]);
    });
    await processReconcileJob({ id: '2', tenant_id: t.id, kind: 'reconcile_invoice', payload: { tenantId: t.id, clientId: c.id, documentId: docScn, invoiceId: invScn, objectKey: keyScn, sha256Hex: shaScn }, attempts: 1, max_attempts: 3 }, {
      pool: ctx.asApp(),
      queue,
      artifacts,
      extractor,
      visionOcrSecondPass: async () => 'INVOICE SCN-100 PO-VIS Total 10.00 USD',
    });

    const runs = await ctx.withTenant(t.id, async (db) => {
      const r = await db.query<{ document_id: string; method: string; image_pages: number }>('SELECT document_id, method, image_pages FROM extraction_runs');
      return r.rows;
    });
    const txtRun = runs.find((r) => r.document_id === docTxt);
    const scnRun = runs.find((r) => r.document_id === docScn);
    expect(txtRun?.method).toBe('text');
    expect(txtRun?.image_pages).toBe(0);
    expect(scnRun?.method).toBe('vision');
    expect(scnRun?.image_pages).toBe(1);
  });
});
