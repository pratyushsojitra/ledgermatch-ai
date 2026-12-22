#!/usr/bin/env node
/**
 * End-to-end local verification against native PostgreSQL 16:
 * Starts API + Worker via tsx, seeds a tenant/PO/receipt, inserts a queued invoice + job,
 * verifies API /health & /metrics, and waits for the worker to reconcile it to `ready_to_approve`.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';

const rootEnv = resolve(import.meta.dirname, '../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const dbUrl = process.env.MIGRATION_DATABASE_URL || 'postgres://postgres:pratyush@localhost:5432/ledgermatch';
const apiPort = 4199;
const apiBase = `http://127.0.0.1:${apiPort}`;

function buildPdf(text) {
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
  const offsets = [];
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

const pool = new pg.Pool({ connectionString: dbUrl });
const tenantId = randomUUID();
const clientId = randomUUID();
const vendorId = randomUUID();
const poId = randomUUID();
const poLineId = randomUUID();
const grId = randomUUID();
const docId = randomUUID();
const invId = randomUUID();
const artifactDir = resolve(import.meta.dirname, '../.data/e2e-artifacts');
const objectKey = `tenants/${tenantId}/clients/${clientId}/${docId}.pdf`;

const slug = `e2e-${randomBytes(3).toString('hex')}`;
await pool.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'E2E Tenant', $2)`, [tenantId, slug]);
await pool.query(
  `INSERT INTO clients (id, tenant_id, legal_name, display_name, ingestion_alias, ingestion_secret_hash)
   VALUES ($1, $2, 'E2E Client', 'E2E Client', $3, $4)`,
  [clientId, tenantId, `${slug}@in.local`, createHash('sha256').update(slug).digest()],
);
await pool.query(
  `INSERT INTO vendors (id, tenant_id, client_id, name, normalized_name, currency)
   VALUES ($1, $2, $3, 'E2E Vendor', 'e2e vendor', 'USD')`,
  [vendorId, tenantId, clientId],
);
await pool.query(
  `INSERT INTO purchase_orders (id, tenant_id, client_id, vendor_id, po_number, currency, status)
   VALUES ($1, $2, $3, $4, 'PO-E2E-1', 'USD', 'open')`,
  [poId, tenantId, clientId, vendorId],
);
await pool.query(
  `INSERT INTO po_line_items (id, tenant_id, client_id, purchase_order_id, line_no, item_code, description, normalized_description, ordered_qty, uom, unit_price_minor, line_total_minor)
   VALUES ($1, $2, $3, $4, 1, 'SKU-E2E', 'E2E Item', 'e2e item', 1, 'EA', 5000, 5000)`,
  [poLineId, tenantId, clientId, poId],
);
await pool.query(
  `INSERT INTO goods_receipts (id, tenant_id, client_id, purchase_order_id, receipt_number, received_at, status)
   VALUES ($1, $2, $3, $4, 'GR-E2E-1', now(), 'posted')`,
  [grId, tenantId, clientId, poId],
);
await pool.query(
  `INSERT INTO goods_receipt_line_items (id, tenant_id, client_id, goods_receipt_id, po_line_item_id, received_qty, accepted_qty, uom)
   VALUES ($1, $2, $3, $4, $5, 1, 1, 'EA')`,
  [randomUUID(), tenantId, clientId, grId, poLineId],
);

const pdf = buildPdf('INVOICE INV-E2E-1 Vendor: E2E Vendor Date: 2026-01-15 PO-E2E-1 Total: $50.00 USD');
const sha = createHash('sha256').update(pdf).digest('hex');
const fullPath = resolve(artifactDir, objectKey);
mkdirSync(resolve(fullPath, '..'), { recursive: true });
writeFileSync(fullPath, pdf);

await pool.query(
  `INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, ingestion_state)
   VALUES ($1, $2, $3, 'upload', 'e2e.pdf', 'application/pdf', $4, $5, $6, 'queued')`,
  [docId, tenantId, clientId, pdf.length, Buffer.from(sha, 'hex'), objectKey],
);
await pool.query(
  `INSERT INTO invoices (id, tenant_id, client_id, document_id, status, match_status)
   VALUES ($1, $2, $3, $4, 'queued', 'not_started')`,
  [invId, tenantId, clientId, docId],
);
await pool.query(
  `INSERT INTO jobs (tenant_id, kind, payload, priority)
   VALUES ($1, 'reconcile_invoice', $2::jsonb, 50)`,
  [tenantId, JSON.stringify({ tenantId, clientId, documentId: docId, invoiceId: invId, objectKey, sha256Hex: sha })],
);

const tsxCli = resolve(import.meta.dirname, '../node_modules/tsx/dist/cli.mjs');
const env = {
  ...process.env,
  NODE_ENV: 'development',
  PORT: String(apiPort),
  DATABASE_URL: dbUrl,
  JWT_SECRET: process.env.JWT_SECRET || 'e2e_local_dev_secret_key_at_least_32_chars',
  TOKEN_ENCRYPTION_KEY_BASE64: process.env.TOKEN_ENCRYPTION_KEY_BASE64 || 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  ARTIFACT_STORE: 'local',
  ARTIFACT_LOCAL_DIR: artifactDir,
  AI_PROVIDER: 'mock',
  OPENAI_API_KEY: '',
};

const apiProc = spawn(process.execPath, [tsxCli, 'apps/api/src/server.ts'], { env, stdio: 'pipe' });
const workerProc = spawn(process.execPath, [tsxCli, 'apps/worker/src/worker.ts'], { env, stdio: 'pipe' });
apiProc.stderr.on('data', (d) => process.stderr.write(d));
workerProc.stderr.on('data', (d) => process.stderr.write(d));

try {
  let healthy = false;
  for (let i = 0; i < 30; i++) {
    healthy = await fetch(`${apiBase}/health`).then((r) => r.ok).catch(() => false);
    if (healthy) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!healthy) throw new Error('API /health did not become ready');
  const metricsRes = await fetch(`${apiBase}/metrics`);
  if (!metricsRes.ok) throw new Error('/metrics check failed');

  let finalStatus = 'queued';
  for (let i = 0; i < 20; i++) {
    const r = await pool.query('SELECT status FROM invoices WHERE id = $1', [invId]);
    finalStatus = r.rows[0]?.status ?? 'unknown';
    if (finalStatus !== 'queued' && finalStatus !== 'extracting') break;
    await new Promise((r) => setTimeout(r, 500));
  }

  console.log(`e2e:local finished -> API /health & /metrics OK, invoice status = ${finalStatus}`);
  if (finalStatus !== 'ready_to_approve') {
    const ex = await pool.query('SELECT * FROM reconciliation_exceptions WHERE invoice_id = $1', [invId]);
    const inv = await pool.query('SELECT match_decision_json FROM invoices WHERE id = $1', [invId]);
    console.error('Exceptions:', JSON.stringify(ex.rows), 'Decision:', JSON.stringify(inv.rows[0]?.match_decision_json));
    throw new Error(`Expected final invoice status 'ready_to_approve', got: ${finalStatus}`);
  }
} finally {
  apiProc.kill('SIGTERM');
  workerProc.kill('SIGTERM');
  await pool.end();
}
