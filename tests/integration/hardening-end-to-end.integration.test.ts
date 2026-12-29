import { createHash, createHmac, randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { buildApiApp } from '../../apps/api/src/app.js';
import { hashPasswordAsync } from '../../apps/api/src/auth/password.js';
import { consumePostgresRateLimit } from '../../apps/api/src/auth/rate-limit.js';
import { processQboSyncJob } from '../../apps/worker/src/qbo-sync.js';
import { processWebhookInbox, runRetentionCleanup } from '../../apps/worker/src/worker.js';
import {
  LocalArtifactStore,
  PostgresIntegrationsRepository,
  PgJobQueue,
} from '@ledgermatch/infrastructure';

function signStandardWebhook(id: string, ts: string, body: Buffer, secret: string): string {
  const key = secret.startsWith('whsec_')
    ? Buffer.from(secret.slice(6), 'base64')
    : Buffer.from(secret, 'utf8');
  const sig = createHmac('sha256', key)
    .update(`${id}.${ts}.${body.toString('utf8')}`)
    .digest('base64');
  return `v1,${sig}`;
}

describe('Hardening End-to-End Integration (real Postgres RLS)', () => {
  let ctx: IntegrationContext;
  let artifacts: LocalArtifactStore;

  beforeAll(async () => {
    ctx = await createIntegrationDb();
    artifacts = new LocalArtifactStore(join(tmpdir(), `lm-it-hardening-${Date.now()}`));
  }, 30_000);

  afterAll(async () => {
    await ctx?.teardown();
  });

  it('1. enforces CSRF X-CSRF-Token on cookie-authenticated mutations', async () => {
    const app = await buildApiApp({
      pool: ctx.asApp(),
      jwtSecret: 'test_jwt_secret_key_at_least_32_characters_long',
      webOrigin: 'http://localhost:3000',
      nodeEnv: 'test',
      encryptionKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    });

    const t = await ctx.seedTenant({ name: 'CSRF Tenant' });
    const c = await ctx.seedClient(t.id);
    const pw = await hashPasswordAsync('CsrfPass123!');
    const m = await ctx.seedUserMembership({
      tenantId: t.id,
      email: 'csrf@example.com',
      role: 'owner',
      passwordHash: pw,
      clientIds: [c.id],
    });
    await ctx.adminPool.query(`UPDATE tenant_memberships SET email_verified_at = now() WHERE id = $1`, [
      m.membershipId,
    ]);

    const loginRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'csrf@example.com', password: 'CsrfPass123!' }),
    });
    const sess = loginRes.cookies.find((ck) => ck.name === 'lm_session')!.value;
    const csrf = loginRes.cookies.find((ck) => ck.name === 'lm_csrf')!.value;

    const noCsrf = await app.inject({
      method: 'POST',
      url: '/v1/clients',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      cookies: { lm_session: sess, lm_csrf: csrf },
      payload: JSON.stringify({ displayName: 'Blocked Client', defaultCurrency: 'USD' }),
    });
    expect(noCsrf.statusCode).toBe(403);

    const withCsrf = await app.inject({
      method: 'POST',
      url: '/v1/clients',
      headers: {
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
        'x-csrf-token': csrf,
      },
      cookies: { lm_session: sess, lm_csrf: csrf },
      payload: JSON.stringify({ displayName: 'Allowed Client', defaultCurrency: 'USD' }),
    });
    expect(withCsrf.statusCode).toBe(201);
    await app.close();
  });

  it('2. saves QBO connection, enqueues qbo_sync job, and syncs bill under FORCE RLS', async () => {
    const qboServer = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url?.includes('/query')) {
        res.end(JSON.stringify({ QueryResponse: { Vendor: [{ Id: 'v-99' }] } }));
        return;
      }
      if (req.url?.includes('/bill')) {
        res.end(JSON.stringify({ Bill: { Id: 'bill-777' } }));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((resolve) => qboServer.listen(0, '127.0.0.1', resolve));
    const qboPort = (qboServer.address() as { port: number }).port;
    process.env.QBO_API_BASE_URL = `http://127.0.0.1:${qboPort}/v3/company`;

    try {
      const t = await ctx.seedTenant({ name: 'QBO Tenant' });
      const c = await ctx.seedClient(t.id);
      const v = await ctx.seedVendor(t.id, c.id, { name: 'QBO Vendor' });
      const m = await ctx.seedUserMembership({
        tenantId: t.id,
        email: 'qbo@example.com',
        role: 'owner',
        passwordHash: await hashPasswordAsync('QboPass123!'),
        clientIds: [c.id],
      });

      const repo = new PostgresIntegrationsRepository(ctx.asApp());
      await repo.saveQboConnection({
        tenantId: t.id,
        membershipId: m.membershipId,
        clientId: c.id,
        realmId: 'realm-123',
        accessToken: 'acc-tok',
        refreshToken: 'ref-tok',
        expiresInSeconds: 3600,
        encryptionKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
        keyVersion: 'v1',
      });

      const docId = randomUUID();
      const invId = randomUUID();
      await ctx.withTenant(t.id, async (db) => {
        await db.query(
          `INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, ingestion_state)
           VALUES ($1, $2, $3, 'upload', 'qbo.pdf', 'application/pdf', 100, $4, 'qbo/qbo.pdf', 'extracted')`,
          [docId, t.id, c.id, createHash('sha256').update(docId).digest()],
        );
        await db.query(
          `INSERT INTO invoices (id, tenant_id, client_id, document_id, vendor_id, invoice_number, currency, total_minor, status, match_status, created_by)
           VALUES ($1, $2, $3, $4, $5, 'INV-QBO-1', 'USD', 12500, 'approved', 'matched', $6)`,
          [invId, t.id, c.id, docId, v.id, m.userId],
        );
      });

      const syncRes = await repo.queueQboBillSync(
        t.id,
        m.membershipId,
        m.userId,
        invId,
        'qbo-idem-1',
      );
      expect(syncRes.status).toBe('pending');

      const jobRes = await ctx.adminPool.query<{ id: string; payload: Record<string, unknown> }>(
        `SELECT id, payload FROM jobs WHERE tenant_id = $1 AND kind = 'qbo_sync'`,
        [t.id],
      );
      expect(jobRes.rowCount).toBe(1);

      await processQboSyncJob(
        { id: jobRes.rows[0]!.id, tenantId: t.id, kind: 'qbo_sync', payload: jobRes.rows[0]!.payload },
        {
          pool: ctx.asApp(),
          encryptionKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
          encryptionKeyVersion: 'v1',
          qboClientId: 'cid',
          qboClientSecret: 'csec',
          qboApiBaseUrl: `http://127.0.0.1:${qboPort}`,
        },
      );

      const invAfter = await ctx.withTenant(t.id, async (db) => {
        const r = await db.query<{ status: string; qbo_bill_id: string | null }>(
          `SELECT status, qbo_bill_id FROM invoices WHERE id = $1`,
          [invId],
        );
        return r.rows[0];
      });
      expect(invAfter?.status).toBe('synced');
      expect(invAfter?.qbo_bill_id).toBe('bill-777');
    } finally {
      qboServer.close();
    }
  });

  it('3. resolves first-time Dodo checkout and Mailtrap inbound with NULL tenant_id under FORCE RLS', async () => {
    const dodoServer = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && req.url === '/checkouts') {
        res.end(
          JSON.stringify({
            session_id: 'cks_first_time_1',
            checkout_url: 'https://test.checkout.dodopayments.com/session/cks_first_time_1',
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((resolve) => dodoServer.listen(0, '127.0.0.1', resolve));
    const dodoPort = (dodoServer.address() as { port: number }).port;
    process.env.DODO_API_URL = `http://127.0.0.1:${dodoPort}`;
    process.env.DODO_API_KEY = 'dodo_test_key';
    process.env.DODO_PRODUCT_PRO_ID = 'pdt_pro_monthly';

    const dodoSecret = 'whsec_test_first_time_secret';
    const app = await buildApiApp({
      pool: ctx.asApp(),
      jwtSecret: 'test_jwt_secret_key_at_least_32_characters_long',
      webOrigin: 'http://localhost:3000',
      nodeEnv: 'test',
      encryptionKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      dodoSecret,
    });

    try {
      const t = await ctx.seedTenant({ name: 'First Upgrade Tenant', planCode: 'pilot' });
      const c = await ctx.seedClient(t.id, { ingestionAlias: 'ap-first@in.ledgermatch.local' });
      const m = await ctx.seedUserMembership({
        tenantId: t.id,
        email: 'first@example.com',
        role: 'owner',
        passwordHash: await hashPasswordAsync('FirstPass123!'),
        clientIds: [c.id],
      });
      await ctx.adminPool.query(`UPDATE tenant_memberships SET email_verified_at = now() WHERE id = $1`, [
        m.membershipId,
      ]);

      const loginRes = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
        payload: JSON.stringify({ email: 'first@example.com', password: 'FirstPass123!' }),
      });
      const sess = loginRes.cookies.find((ck) => ck.name === 'lm_session')!.value;
      const csrf = loginRes.cookies.find((ck) => ck.name === 'lm_csrf')!.value;

      const checkoutRes = await app.inject({
        method: 'POST',
        url: '/v1/billing/checkout',
        headers: {
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
          'x-csrf-token': csrf,
        },
        cookies: { lm_session: sess, lm_csrf: csrf },
        payload: JSON.stringify({ planCode: 'pro' }),
      });
      expect(checkoutRes.statusCode).toBe(200);

      const whId = 'evt_dodo_first_1';
      const ts = String(Math.floor(Date.now() / 1000));
      const dodoPayload = Buffer.from(
        JSON.stringify({
          type: 'subscription.active',
          data: {
            subscription_id: 'sub_new_999',
            customer: { customer_id: 'cust_new_999' },
            checkout_session_id: 'cks_first_time_1',
            product_id: 'pdt_pro_monthly',
          },
        }),
      );
      const whRes = await app.inject({
        method: 'POST',
        url: '/v1/webhooks/dodo',
        headers: {
          'content-type': 'application/json',
          'webhook-id': whId,
          'webhook-timestamp': ts,
          'webhook-signature': signStandardWebhook(whId, ts, dodoPayload, dodoSecret),
        },
        payload: dodoPayload,
      });
      expect([200, 202]).toContain(whRes.statusCode);

      // Also insert Mailtrap webhook with NULL tenant_id via ledgermatch_webhook_ingest
      const pdfMagic = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(64, 66)]);
      await ctx.asWebhookIngest().query(
        `INSERT INTO webhook_inbox (provider, tenant_id, client_id, provider_event_id, event_type, source, raw_body, signature_verified, process_status)
         VALUES ('mailtrap', NULL, NULL, 'evt_mt_null_tenant', 'mailtrap.inbound', 'mailtrap', $1, true, 'received')`,
        [
          Buffer.from(
            JSON.stringify({
              to: 'ap-first@in.ledgermatch.local',
              attachments: [
                { filename: 'inv.pdf', contentType: 'application/pdf', contentBase64: pdfMagic.toString('base64') },
              ],
            }),
          ),
        ],
      );

      const queue = new PgJobQueue(ctx.asApp());
      const processed = await processWebhookInbox(ctx.asApp(), queue, artifacts);
      expect(processed).toBe(2);

      const tenantRow = await ctx.adminPool.query<{ plan_code: string }>(
        `SELECT plan_code FROM tenants WHERE id = $1`,
        [t.id],
      );
      expect(tenantRow.rows[0]?.plan_code).toBe('pro');

      const inboxRows = await ctx.adminPool.query<{ process_status: string }>(
        `SELECT process_status FROM webhook_inbox WHERE provider_event_id IN ('evt_dodo_first_1', 'evt_mt_null_tenant')`,
      );
      expect(inboxRows.rows.every((r) => r.process_status === 'processed')).toBe(true);
    } finally {
      dodoServer.close();
      await app.close();
    }
  });

  it('4. enforces paid plan monthly document limit under RESTRICTIVE RLS (402 PLAN_DOC_LIMIT_REACHED)', async () => {
    const t = await ctx.seedTenant({ name: 'Paid Quota Tenant', planCode: 'starter' });
    const c = await ctx.seedClient(t.id);
    const repo = new PostgresIntegrationsRepository(ctx.asApp());
    await ctx.adminPool.query(
      `INSERT INTO billing_subscriptions (tenant_id, provider, provider_customer_id, provider_subscription_id, plan_code, subscription_status, current_period_end)
       VALUES ($1, 'dodo', 'cust_quota_1', 'sub_quota_1', 'starter', 'active', now() + interval '15 days')`,
      [t.id],
    );
    const entitlement = await ctx.adminPool.query<{ docs_per_month: number }>(
      `SELECT docs_per_month FROM plan_entitlements WHERE plan_code = 'starter'`,
    );
    const limit = entitlement.rows[0]!.docs_per_month;

    await ctx.adminPool.query(
      `INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, ingestion_state, received_at)
       SELECT gen_random_uuid(), $1, $2, 'upload', 'd.pdf', 'application/pdf', 100, decode(md5(g::text), 'hex'), 'k/' || g, 'extracted', now()
       FROM generate_series(1, $3) AS g`,
      [t.id, c.id, limit],
    );

    const quotaRes = await repo.consumeUploadQuota(t.id);
    expect(quotaRes).toMatchObject({
      allowed: false,
      code: 'PLAN_DOC_LIMIT_REACHED',
    });
  });

  it('5. returns 403 MAKER_CHECKER_VIOLATION when uploader tries to approve own invoice', async () => {
    const app = await buildApiApp({
      pool: ctx.asApp(),
      jwtSecret: 'test_jwt_secret_key_at_least_32_characters_long',
      webOrigin: 'http://localhost:3000',
      nodeEnv: 'test',
      encryptionKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    });

    try {
      const t = await ctx.seedTenant({ name: 'Maker Checker Tenant' });
      await ctx.adminPool.query(`UPDATE tenants SET require_second_approver = true WHERE id = $1`, [t.id]);
      const c = await ctx.seedClient(t.id);
      const v = await ctx.seedVendor(t.id, c.id, { name: 'MC Vendor' });
      const m = await ctx.seedUserMembership({
        tenantId: t.id,
        email: 'maker@example.com',
        role: 'owner',
        passwordHash: await hashPasswordAsync('MakerPass123!'),
        clientIds: [c.id],
      });
      await ctx.adminPool.query(`UPDATE tenant_memberships SET email_verified_at = now() WHERE id = $1`, [
        m.membershipId,
      ]);

      const docId = randomUUID();
      const invId = randomUUID();
      await ctx.withTenant(t.id, async (db) => {
        await db.query(
          `INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, ingestion_state)
           VALUES ($1, $2, $3, 'upload', 'mc.pdf', 'application/pdf', 100, $4, 'mc/mc.pdf', 'extracted')`,
          [docId, t.id, c.id, createHash('sha256').update(docId).digest()],
        );
        await db.query(
          `INSERT INTO invoices (id, tenant_id, client_id, document_id, vendor_id, invoice_number, currency, total_minor, status, match_status, created_by)
           VALUES ($1, $2, $3, $4, $5, 'INV-MC-1', 'USD', 5000, 'needs_review', 'exception', $6)`,
          [invId, t.id, c.id, docId, v.id, m.userId],
        );
      });

      const loginRes = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
        payload: JSON.stringify({ email: 'maker@example.com', password: 'MakerPass123!' }),
      });
      const sess = loginRes.cookies.find((ck) => ck.name === 'lm_session')!.value;
      const csrf = loginRes.cookies.find((ck) => ck.name === 'lm_csrf')!.value;

      const decRes = await app.inject({
        method: 'POST',
        url: `/v1/invoices/${invId}/decision`,
        headers: {
          origin: 'http://localhost:3000',
          'content-type': 'application/json',
          'x-csrf-token': csrf,
        },
        cookies: { lm_session: sess, lm_csrf: csrf },
        payload: JSON.stringify({ decision: 'approve', expectedVersion: 1 }),
      });
      expect(decRes.statusCode).toBe(403);
      expect(decRes.json().error).toBe('MAKER_CHECKER_VIOLATION');
    } finally {
      await app.close();
    }
  });

  it('6. runRetentionCleanup deletes expired documents with document_pages and extraction_runs without FK errors', async () => {
    const t = await ctx.seedTenant({ name: 'Retention FK Tenant' });
    const c = await ctx.seedClient(t.id);
    const docId = randomUUID();

    await ctx.adminPool.query(
      `INSERT INTO documents (id, tenant_id, client_id, source_kind, original_filename, media_type, byte_size, content_sha256, object_key, ingestion_state, received_at)
       VALUES ($1, $2, $3, 'upload', 'fk-doc.pdf', 'application/pdf', 120, $4, 'ret/fk-doc.pdf', 'extracted', now() - interval '120 days')`,
      [docId, t.id, c.id, createHash('sha256').update('fk-doc').digest()],
    );
    await ctx.adminPool.query(
      `INSERT INTO document_pages (document_id, tenant_id, client_id, page_number, page_kind)
       VALUES ($1, $2, $3, 1, 'unknown')`,
      [docId, t.id, c.id],
    );
    await ctx.adminPool.query(
      `INSERT INTO extraction_runs (tenant_id, client_id, document_id, idempotency_key, model_name, prompt_version, schema_version, status)
       VALUES ($1, $2, $3, 'idem-fk-1', 'gemini-2.5-flash', 'v1', 'v1', 'succeeded')`,
      [t.id, c.id, docId],
    );

    await runRetentionCleanup(ctx.asApp(), artifacts, 90);

    const remaining = await ctx.adminPool.query(`SELECT id FROM documents WHERE id = $1`, [docId]);
    expect(remaining.rowCount).toBe(0);
  });

  it('7. consumePostgresRateLimit allows exact maxTokens before rejecting', async () => {
    const key = `rl-exact-${Date.now()}`;
    const r1 = await consumePostgresRateLimit(ctx.asApp(), key, 2, 60_000);
    const r2 = await consumePostgresRateLimit(ctx.asApp(), key, 2, 60_000);
    const r3 = await consumePostgresRateLimit(ctx.asApp(), key, 2, 60_000);

    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(true);
    expect(r3.allowed).toBe(false);
  });

  it('8. upload-pdf rejects unknown clientId BEFORE storing artifact on disk', async () => {
    const t = await ctx.seedTenant({ name: 'Orphan Upload Guard Tenant' });
    const c = await ctx.seedClient(t.id);
    const m = await ctx.seedUserMembership({
      tenantId: t.id,
      email: 'uploadguard@example.com',
      role: 'owner',
      passwordHash: await hashPasswordAsync('UploadGuard123!'),
      clientIds: [c.id],
    });
    await ctx.adminPool.query(`UPDATE tenant_memberships SET email_verified_at = now() WHERE id = $1`, [m.membershipId]);

    const isolatedDir = join(tmpdir(), `lm-orphan-guard-${Date.now()}`);
    const isolatedArtifacts = new LocalArtifactStore(isolatedDir);
    const app = await buildApiApp({
      pool: ctx.asApp(),
      jwtSecret: 'test_jwt_secret_key_at_least_32_characters_long',
      webOrigin: 'http://localhost:3000',
      nodeEnv: 'test',
      encryptionKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      artifacts: isolatedArtifacts,
    });

    try {
      const loginRes = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
        payload: JSON.stringify({ email: 'uploadguard@example.com', password: 'UploadGuard123!' }),
      });
      const sess = loginRes.cookies.find((ck) => ck.name === 'lm_session')!.value;
      const csrf = loginRes.cookies.find((ck) => ck.name === 'lm_csrf')!.value;

      const boundary = '----LedgerMatchBoundary';
      const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n', 'utf8');
      const multipartBody = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="test.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
        pdfBytes,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);

      const bogusClientId = randomUUID();
      const uploadRes = await app.inject({
        method: 'POST',
        url: `/v1/invoices/upload-pdf?clientId=${bogusClientId}`,
        cookies: { lm_session: sess, lm_csrf: csrf },
        headers: {
          origin: 'http://localhost:3000',
          'x-csrf-token': csrf,
          'content-type': `multipart/form-data; boundary=${boundary}`,
        },
        payload: multipartBody,
      });

      expect(uploadRes.statusCode).toBe(404);
      expect(uploadRes.json().error).toBe('CLIENT_NOT_FOUND');
      expect(existsSync(isolatedDir) ? readdirSync(isolatedDir) : []).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});
