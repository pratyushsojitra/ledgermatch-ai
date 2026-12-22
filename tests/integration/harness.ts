import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import pg from 'pg';

const rootEnv = resolve(import.meta.dirname, '../../.env');
if (existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

const ADMIN_URL =
  process.env.MIGRATION_DATABASE_URL ||
  'postgres://postgres:pratyush@localhost:5432/postgres';

export interface IntegrationContext {
  dbName: string;
  adminPool: pg.Pool;
  appPool: pg.Pool;
  webhookPool: pg.Pool;
  asApp: () => pg.Pool;
  asWebhookIngest: () => pg.Pool;
  withTenant: <T>(tenantId: string, fn: (client: pg.PoolClient) => Promise<T>) => Promise<T>;
  seedTenant: (opts?: { name?: string; planCode?: string; monthlyExtractionLimit?: number; autoApproveMatched?: boolean; requireSecondApprover?: boolean }) => Promise<{ id: string; slug: string }>;
  seedClient: (tenantId: string, opts?: { displayName?: string; ingestionAlias?: string; defaultCurrency?: string }) => Promise<{ id: string; ingestionAlias: string }>;
  seedVendor: (tenantId: string, clientId: string, opts?: { name?: string; currency?: string }) => Promise<{ id: string; name: string }>;
  seedPo: (opts: {
    tenantId: string;
    clientId: string;
    vendorId: string;
    poNumber?: string;
    currency?: string;
    lines: Array<{ lineNo: number; itemCode?: string | null; description?: string; orderedQty: string; uom?: string; unitPriceMinor: bigint }>;
  }) => Promise<{ poId: string; poNumber: string; lineIds: string[] }>;
  seedReceipt: (opts: {
    tenantId: string;
    clientId: string;
    poId: string;
    poLineId: string;
    receivedQty: string;
    acceptedQty: string;
    uom?: string;
  }) => Promise<{ receiptId: string }>;
  seedUserMembership: (opts: {
    tenantId: string;
    email?: string;
    role?: 'owner' | 'admin' | 'bookkeeper' | 'reviewer' | 'read_only';
    passwordHash?: string;
    clientIds?: string[];
  }) => Promise<{ userId: string; membershipId: string; email: string }>;
  teardown: () => Promise<void>;
}

export async function createIntegrationDb(): Promise<IntegrationContext> {
  const dbName = `ledgermatch_it_${randomBytes(4).toString('hex')}`;
  const baseUrl = new URL(ADMIN_URL);
  baseUrl.pathname = '/postgres';

  const setupClient = new pg.Client({ connectionString: baseUrl.toString() });
  await setupClient.connect();
  try {
    await setupClient.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await setupClient.end();
  }

  const targetAdminUrl = new URL(ADMIN_URL);
  targetAdminUrl.pathname = `/${dbName}`;
  const adminPool = new pg.Pool({ connectionString: targetAdminUrl.toString(), max: 5 });

  // Ensure runtime roles exist with NOBYPASSRLS
  await adminPool.query(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledgermatch_app') THEN
        CREATE ROLE ledgermatch_app WITH LOGIN PASSWORD 'it_app_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
      ELSE
        ALTER ROLE ledgermatch_app WITH LOGIN PASSWORD 'it_app_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ledgermatch_webhook_ingest') THEN
        CREATE ROLE ledgermatch_webhook_ingest WITH LOGIN PASSWORD 'it_wh_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
      ELSE
        ALTER ROLE ledgermatch_webhook_ingest WITH LOGIN PASSWORD 'it_wh_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
      END IF;
    END $$;
  `);

  const migDir = resolve(import.meta.dirname, '../../migrations');
  const files = readdirSync(migDir)
    .filter((f) => f.endsWith('.sql') && !f.startsWith('004_verify'))
    .sort();

  for (const f of files) {
    const sql = readFileSync(join(migDir, f), 'utf8');
    await adminPool.query('BEGIN');
    try {
      await adminPool.query(sql);
      await adminPool.query('COMMIT');
    } catch (err) {
      await adminPool.query('ROLLBACK');
      throw new Error(`Migration ${f} failed in integration harness: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const appUrl = new URL(targetAdminUrl.toString());
  appUrl.username = 'ledgermatch_app';
  appUrl.password = 'it_app_pw';
  const appPool = new pg.Pool({ connectionString: appUrl.toString(), max: 10 });

  const whUrl = new URL(targetAdminUrl.toString());
  whUrl.username = 'ledgermatch_webhook_ingest';
  whUrl.password = 'it_wh_pw';
  const webhookPool = new pg.Pool({ connectionString: whUrl.toString(), max: 5 });

  async function withTenant<T>(tenantId: string, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await appPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [tenantId]);
      await client.query(`SELECT set_config('app.actor_scope', 'system', true)`);
      const res = await fn(client);
      await client.query('COMMIT');
      return res;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  return {
    dbName,
    adminPool,
    appPool,
    webhookPool,
    asApp: () => appPool,
    asWebhookIngest: () => webhookPool,
    withTenant,

    async seedTenant(opts = {}) {
      const id = randomUUID();
      const slug = `it-${id.slice(0, 8)}`;
      await adminPool.query(
        `INSERT INTO tenants (id, name, slug, plan_code, monthly_extraction_limit)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          id,
          opts.name ?? `Tenant ${slug}`,
          slug,
          opts.planCode ?? 'pilot',
          opts.monthlyExtractionLimit ?? 500,
        ],
      );
      return { id, slug };
    },

    async seedClient(tenantId, opts = {}) {
      const id = randomUUID();
      const ingestionAlias = opts.ingestionAlias ?? `ap-${id.slice(0, 8)}@in.ledgermatch.local`;
      await withTenant(tenantId, async (c) => {
        await c.query(
          `INSERT INTO clients (id, tenant_id, legal_name, display_name, ingestion_alias, ingestion_secret_hash, default_currency)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            id,
            tenantId,
            opts.displayName ?? 'Integration Client LLC',
            opts.displayName ?? 'Integration Client',
            ingestionAlias,
            createHash('sha256').update(id).digest(),
            opts.defaultCurrency ?? 'USD',
          ],
        );
      });
      return { id, ingestionAlias };
    },

    async seedVendor(tenantId, clientId, opts = {}) {
      const id = randomUUID();
      const name = opts.name ?? 'Acme Supplies';
      await withTenant(tenantId, async (c) => {
        await c.query(
          `INSERT INTO vendors (id, tenant_id, client_id, name, normalized_name, currency)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [id, tenantId, clientId, name, name.trim().toLowerCase(), opts.currency ?? 'USD'],
        );
      });
      return { id, name };
    },

    async seedPo(opts) {
      const poId = randomUUID();
      const poNumber = opts.poNumber ?? `PO-${poId.slice(0, 6).toUpperCase()}`;
      const lineIds: string[] = [];
      await withTenant(opts.tenantId, async (c) => {
        await c.query(
          `INSERT INTO purchase_orders (id, tenant_id, client_id, vendor_id, po_number, currency, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'open')`,
          [poId, opts.tenantId, opts.clientId, opts.vendorId, poNumber, opts.currency ?? 'USD'],
        );
        for (const l of opts.lines) {
          const lineId = randomUUID();
          lineIds.push(lineId);
          const desc = l.description ?? `Line ${l.lineNo}`;
          const lineTotal = BigInt(Math.round(Number(l.orderedQty))) * l.unitPriceMinor;
          await c.query(
            `INSERT INTO po_line_items (id, tenant_id, client_id, purchase_order_id, line_no, item_code, description, normalized_description, ordered_qty, uom, unit_price_minor, line_total_minor)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [
              lineId,
              opts.tenantId,
              opts.clientId,
              poId,
              l.lineNo,
              l.itemCode ?? null,
              desc,
              desc.trim().toLowerCase(),
              l.orderedQty,
              l.uom ?? 'EA',
              l.unitPriceMinor.toString(),
              lineTotal.toString(),
            ],
          );
        }
      });
      return { poId, poNumber, lineIds };
    },

    async seedReceipt(opts) {
      const receiptId = randomUUID();
      await withTenant(opts.tenantId, async (c) => {
        await c.query(
          `INSERT INTO goods_receipts (id, tenant_id, client_id, purchase_order_id, receipt_number, received_at, status)
           VALUES ($1, $2, $3, $4, $5, now(), 'posted')`,
          [receiptId, opts.tenantId, opts.clientId, opts.poId, `GR-${receiptId.slice(0, 6)}`],
        );
        await c.query(
          `INSERT INTO goods_receipt_line_items (id, tenant_id, client_id, goods_receipt_id, po_line_item_id, received_qty, accepted_qty, uom)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [randomUUID(), opts.tenantId, opts.clientId, receiptId, opts.poLineId, opts.receivedQty, opts.acceptedQty, opts.uom ?? 'EA'],
        );
      });
      return { receiptId };
    },

    async seedUserMembership(opts) {
      const userId = randomUUID();
      const membershipId = randomUUID();
      const email = opts.email ?? `user-${userId.slice(0, 6)}@example.com`;
      await withTenant(opts.tenantId, async (c) => {
        await c.query(
          `INSERT INTO tenant_memberships (id, tenant_id, user_id, email, role, status, full_name, password_hash)
           VALUES ($1, $2, $3, $4, $5, 'active', 'Test User', $6)`,
          [membershipId, opts.tenantId, userId, email, opts.role ?? 'owner', opts.passwordHash ?? 'hash'],
        );
        for (const cid of opts.clientIds ?? []) {
          await c.query(
            `INSERT INTO member_client_access (tenant_id, membership_id, client_id)
             VALUES ($1, $2, $3)`,
            [opts.tenantId, membershipId, cid],
          );
        }
      });
      return { userId, membershipId, email };
    },

    async teardown() {
      await webhookPool.end();
      await appPool.end();
      await adminPool.end();
      const dropClient = new pg.Client({ connectionString: baseUrl.toString() });
      await dropClient.connect();
      try {
        await dropClient.query(
          'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
          [dbName],
        );
        await dropClient.query(`DROP DATABASE IF EXISTS "${dbName}"`);
      } finally {
        await dropClient.end();
      }
    },
  };
}
