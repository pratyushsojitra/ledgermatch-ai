#!/usr/bin/env node
/**
 * Idempotent Demo Workspace Seeder (for local walkthroughs & live resume demos).
 * Reads DEMO_EMAIL and DEMO_PASSWORD from env (never hardcodes credentials).
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import pg from 'pg';

const rootDir = resolve(import.meta.dirname, '..');
const rootEnv = resolve(rootDir, '.env');
if (existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

const demoEmail = (process.env.DEMO_EMAIL || '').trim().toLowerCase();
const demoPassword = process.env.DEMO_PASSWORD || '';
if (!demoEmail || demoPassword.length < 10) {
  console.error('Set DEMO_EMAIL and DEMO_PASSWORD (min 10 chars) before running db:seed-demo.');
  process.exit(1);
}

const connStr = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
if (!connStr) {
  console.error('DATABASE_URL or MIGRATION_DATABASE_URL is required.');
  process.exit(1);
}

const require = createRequire(resolve(rootDir, 'apps/api/package.json'));
const argon2 = require('argon2');

const sslMode = process.env.PG_SSL || '';
const needsSsl =
  sslMode === 'require' ||
  sslMode === 'verify-full' ||
  connStr.includes('sslmode=require') ||
  connStr.includes('sslmode=verify-full');

const pool = new pg.Pool(
  needsSsl ? { connectionString: connStr, ssl: { rejectUnauthorized: sslMode === 'verify-full' } } : { connectionString: connStr },
);

const DEMO_SLUG = 'apex-demo-firm';

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existingMember = await client.query(
      `SELECT tm.id, tm.tenant_id FROM tenant_memberships tm WHERE LOWER(tm.email::text) = $1 LIMIT 1`,
      [demoEmail],
    );
    if (existingMember.rowCount > 0) {
      await client.query('ROLLBACK');
      console.log(`Demo user ${demoEmail} already exists; skipping seed.`);
      return;
    }

    const pwHash = await argon2.hash(demoPassword, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });

    const tenantId = randomUUID();
    const userId = randomUUID();
    const membershipId = randomUUID();
    const client1Id = randomUUID();
    const client2Id = randomUUID();
    const vendorId = randomUUID();
    const po1Id = randomUUID();
    const po1LineId = randomUUID();
    const gr1Id = randomUUID();
    const po2Id = randomUUID();
    const po2LineId = randomUUID();
    const gr2Id = randomUUID();
    const doc1Id = randomUUID();
    const doc2Id = randomUUID();
    const inv1Id = randomUUID();
    const inv2Id = randomUUID();

    await client.query(
      `INSERT INTO tenants (id, name, slug, default_currency, plan_code, status)
       VALUES ($1, 'Apex Bookkeeping Demo', $2, 'USD', 'pilot', 'active')
       ON CONFLICT (slug) DO NOTHING`,
      [tenantId, DEMO_SLUG],
    );
    const tRow = await client.query(`SELECT id FROM tenants WHERE slug = $1 LIMIT 1`, [DEMO_SLUG]);
    const actualTenantId = tRow.rows[0].id;

    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [actualTenantId]);
    await client.query(`SELECT set_config('app.actor_scope', 'system', true)`);

    await client.query(
      `INSERT INTO tenant_memberships
         (id, tenant_id, user_id, email, full_name, role, status, password_hash, email_verified_at)
       VALUES ($1, $2, $3, $4, 'Demo Controller', 'owner', 'active', $5, now())`,
      [membershipId, actualTenantId, userId, demoEmail, pwHash],
    );

    await client.query(
      `INSERT INTO clients (id, tenant_id, legal_name, display_name, default_currency, ingestion_alias, ingestion_secret_hash)
       VALUES
         ($1, $2, 'Acme Manufacturing Inc.', 'Acme Manufacturing', 'USD', $3, $4),
         ($5, $2, 'Northstar Logistics LLC', 'Northstar Logistics', 'USD', $6, $7)`,
      [
        client1Id,
        actualTenantId,
        `acme-${actualTenantId.slice(0, 6)}@in.ledgermatch.app`,
        createHash('sha256').update(client1Id).digest(),
        client2Id,
        `northstar-${actualTenantId.slice(0, 6)}@in.ledgermatch.app`,
        createHash('sha256').update(client2Id).digest(),
      ],
    );

    await client.query(
      `INSERT INTO vendors (id, tenant_id, client_id, name, normalized_name, currency)
       VALUES ($1, $2, $3, 'Pacific Supply Co.', 'pacific supply co.', 'USD')`,
      [vendorId, actualTenantId, client1Id],
    );

    await client.query(
      `INSERT INTO purchase_orders (id, tenant_id, client_id, vendor_id, po_number, currency, status)
       VALUES
         ($1, $2, $3, $4, 'PO-DEMO-100', 'USD', 'open'),
         ($5, $2, $3, $4, 'PO-DEMO-101', 'USD', 'open')`,
      [po1Id, actualTenantId, client1Id, vendorId, po2Id],
    );

    await client.query(
      `INSERT INTO po_line_items
         (id, tenant_id, client_id, purchase_order_id, line_no, item_code, description, normalized_description, ordered_qty, uom, unit_price_minor, line_total_minor)
       VALUES
         ($1, $2, $3, $4, 1, 'SKU-VALVE-10', 'Industrial Brass Valve', 'industrial brass valve', 10, 'EA', 25000, 250000),
         ($5, $2, $3, $6, 1, 'SKU-PUMP-20', 'Hydraulic Micro Pump', 'hydraulic micro pump', 4, 'EA', 120000, 480000)`,
      [po1LineId, actualTenantId, client1Id, po1Id, po2LineId, po2Id],
    );

    await client.query(
      `INSERT INTO goods_receipts (id, tenant_id, client_id, purchase_order_id, receipt_number, received_at, status)
       VALUES
         ($1, $2, $3, $4, 'GR-DEMO-100', now() - interval '2 days', 'posted'),
         ($5, $2, $3, $6, 'GR-DEMO-101', now() - interval '1 day', 'posted')`,
      [gr1Id, actualTenantId, client1Id, po1Id, gr2Id, po2Id],
    );

    await client.query(
      `INSERT INTO goods_receipt_line_items (id, tenant_id, client_id, goods_receipt_id, po_line_item_id, received_qty, accepted_qty, uom)
       VALUES
         ($1, $2, $3, $4, $5, 10, 10, 'EA'),
         ($6, $2, $3, $7, $8, 4, 4, 'EA')`,
      [randomUUID(), actualTenantId, client1Id, gr1Id, po1LineId, randomUUID(), gr2Id, po2LineId],
    );

    await client.query(
      `INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, ingestion_state)
       VALUES
         ($1, $2, $3, 'upload', 'INV-DEMO-100.pdf', 'application/pdf', 1024, $4, $5, 'extracted'),
         ($6, $2, $3, 'upload', 'INV-DEMO-101.pdf', 'application/pdf', 1024, $7, $8, 'extracted')`,
      [
        doc1Id,
        actualTenantId,
        client1Id,
        createHash('sha256').update('demo-doc-1').digest(),
        `demo/${doc1Id}.pdf`,
        doc2Id,
        createHash('sha256').update('demo-doc-2').digest(),
        `demo/${doc2Id}.pdf`,
      ],
    );

    // 1. Clean 3-way match ready for human approval (created_by NULL so demo reviewer can approve without maker-checker self-conflict)
    await client.query(
      `INSERT INTO invoices
         (id, tenant_id, client_id, document_id, vendor_id, invoice_number, invoice_date, currency,
          subtotal_minor, discount_minor, shipping_minor, tax_minor, total_minor, po_number_candidates,
          status, match_status)
       VALUES
         ($1, $2, $3, $4, $5, 'INV-DEMO-100', current_date - 1, 'USD', 250000, 0, 0, 0, 250000, ARRAY['PO-DEMO-100'], 'ready_to_approve', 'matched'),
         ($6, $2, $3, $7, $5, 'INV-DEMO-101', current_date, 'USD', 528000, 0, 0, 0, 528000, ARRAY['PO-DEMO-101'], 'needs_review', 'exception')`,
      [inv1Id, actualTenantId, client1Id, doc1Id, vendorId, inv2Id, doc2Id],
    );

    await client.query(
      `INSERT INTO invoice_line_items
         (tenant_id, client_id, invoice_id, line_no, po_line_item_id, description, normalized_description, item_code, quantity, uom, unit_price_minor, line_total_minor, evidence_page)
       VALUES
         ($1, $2, $3, 1, $4, 'Industrial Brass Valve', 'industrial brass valve', 'SKU-VALVE-10', 10, 'EA', 25000, 250000, 1),
         ($1, $2, $5, 1, $6, 'Hydraulic Micro Pump (10% overbilled unit price)', 'hydraulic micro pump', 'SKU-PUMP-20', 4, 'EA', 132000, 528000, 1)`,
      [actualTenantId, client1Id, inv1Id, po1LineId, inv2Id, po2LineId],
    );

    await client.query(
      `INSERT INTO reconciliation_exceptions
         (tenant_id, client_id, invoice_id, exception_code, severity, status, expected_value, actual_value)
       VALUES
         ($1, $2, $3, 'PRICE_VARIANCE', 'critical', 'open', '{"unitPriceMinor":"120000"}'::jsonb, '{"unitPriceMinor":"132000","poNumber":"PO-DEMO-101"}'::jsonb)`,
      [actualTenantId, client1Id, inv2Id],
    );

    await client.query('COMMIT');
    console.log(`Seeded demo workspace (${DEMO_SLUG}) for verified owner ${demoEmail}.`);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Demo seed failed:', err.message);
  process.exit(1);
});
