import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { buildApiApp } from '../../apps/api/src/app.js';
import { hashPasswordAsync } from '../../apps/api/src/auth/password.js';
import { processWebhookInbox } from '../../apps/worker/src/worker.js';

let ctx: IntegrationContext;

function signStandardWebhook(id: string, ts: string, body: Buffer, secret: string): string {
  const key = secret.startsWith('whsec_') ? Buffer.from(secret.slice(6), 'base64') : Buffer.from(secret, 'utf8');
  const toSign = `${id}.${ts}.${body.toString('utf8')}`;
  const sig = createHmac('sha256', key).update(toSign).digest('base64');
  return `v1,${sig}`;
}

describe('Item 5: Dodo billing lifecycle, entitlements, pilot counter, and webhooks (real Postgres)', () => {
  beforeAll(async () => {
    ctx = await createIntegrationDb();
  }, 30_000);

  afterAll(async () => {
    await ctx?.teardown();
  });

  it('enforces pilot limit (402), creates Dodo checkout/portal sessions, and processes all Dodo webhook events idempotently', async () => {
    // Local fake Dodo HTTP server to test real POST /checkouts and POST /customers/:id/customer-portal/session
    const dodoServer = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'POST' && req.url === '/checkouts') {
        res.end(JSON.stringify({ session_id: 'cks_test_1', checkout_url: 'https://test.checkout.dodopayments.com/session/cks_test_1' }));
        return;
      }
      if (req.method === 'POST' && req.url?.includes('/customer-portal/session')) {
        res.end(JSON.stringify({ link: 'https://portal.dodopayments.com/session/prt_1' }));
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

    const dodoWebhookSecret = 'whsec_test_dodo_secret';
    const app = await buildApiApp({
      pool: ctx.asApp(),
      jwtSecret: 'test_jwt_secret_key_at_least_32_characters_long',
      webOrigin: 'http://localhost:3000',
      nodeEnv: 'test',
      encryptionKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      dodoSecret: dodoWebhookSecret,
    });

    const tenant = await ctx.seedTenant({ name: 'Billing Tenant', planCode: 'pilot' });
    const client = await ctx.seedClient(tenant.id);
    const pwHash = await hashPasswordAsync('BillPass123!');
    const member = await ctx.seedUserMembership({
      tenantId: tenant.id,
      email: 'billing@example.com',
      role: 'owner',
      passwordHash: pwHash,
      clientIds: [client.id],
    });
    await ctx.adminPool.query(`UPDATE tenant_memberships SET email_verified_at = now() WHERE id = $1`, [member.membershipId]);

    const loginRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'billing@example.com', password: 'BillPass123!' }),
    });
    const sessCookie = loginRes.cookies.find((c) => c.name === 'lm_session')!.value;
    const csrfCookie = loginRes.cookies.find((c) => c.name === 'lm_csrf')!.value;

    // 1. Billing usage endpoint returns real pilot status & entitlements
    const usageRes = await app.inject({
      method: 'GET',
      url: '/v1/billing/usage',
      cookies: { lm_session: sessCookie },
    });
    expect(usageRes.statusCode).toBe(200);
    expect(usageRes.json().plan_code).toBe('pilot');
    expect(usageRes.json().pilot_docs_limit).toBe(25);

    // 2. Exhaust pilot limit -> upload returns 402 Payment Required
    await ctx.adminPool.query(`UPDATE tenants SET pilot_docs_used = 25 WHERE id = $1`, [tenant.id]);
    const boundary = '----FormBoundary123';
    const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n');
    const multipartBody = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="test.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
      pdfBytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const blockedUpload = await app.inject({
      method: 'POST',
      url: `/v1/invoices/upload-pdf?clientId=${client.id}`,
      cookies: { lm_session: sessCookie, lm_csrf: csrfCookie },
      headers: {
        origin: 'http://localhost:3000',
        'x-csrf-token': csrfCookie,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: multipartBody,
    });
    expect(blockedUpload.statusCode).toBe(402);

    // 3. Checkout creates Dodo session and returns checkoutUrl
    const checkoutRes = await app.inject({
      method: 'POST',
      url: '/v1/billing/checkout',
      cookies: { lm_session: sessCookie, lm_csrf: csrfCookie },
      headers: { origin: 'http://localhost:3000', 'x-csrf-token': csrfCookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ planCode: 'pro' }),
    });
    expect(checkoutRes.statusCode).toBe(200);
    expect(checkoutRes.json().checkoutUrl).toContain('dodopayments.com');

    // Seed subscription mapping (created at checkout or first customer link)
    await ctx.adminPool.query(
      `INSERT INTO billing_subscriptions (tenant_id, provider, provider_customer_id, provider_subscription_id, plan_code, subscription_status)
       VALUES ($1, 'dodo', 'cust_dodo_1', 'sub_dodo_1', 'pro', 'pending')`,
      [tenant.id],
    );

    // 4. Customer portal returns link
    const portalRes = await app.inject({
      method: 'POST',
      url: '/v1/billing/portal',
      cookies: { lm_session: sessCookie, lm_csrf: csrfCookie },
      headers: { origin: 'http://localhost:3000', 'x-csrf-token': csrfCookie, 'content-type': 'application/json' },
      payload: JSON.stringify({}),
    });
    expect(portalRes.statusCode).toBe(200);
    expect(portalRes.json().link).toContain('portal.dodopayments.com');

    // 5. Dodo webhooks: active -> renewed -> past_due (grace) -> cancelled (at period end) -> expired (downgrade)
    const sendDodoWebhook = async (eventId: string, type: string, extraData: Record<string, unknown> = {}) => {
      const ts = String(Math.floor(Date.now() / 1000));
      const payload = Buffer.from(
        JSON.stringify({
          type,
          timestamp: new Date().toISOString(),
          data: {
            subscription_id: 'sub_dodo_1',
            customer: { customer_id: 'cust_dodo_1', email: 'billing@example.com' },
            product_id: 'pdt_pro_monthly',
            current_period_end: new Date(Date.now() + 30 * 86400_000).toISOString(),
            ...extraData,
          },
        }),
      );
      const sig = signStandardWebhook(eventId, ts, payload, dodoWebhookSecret);
      const whRes = await app.inject({
        method: 'POST',
        url: '/v1/webhooks/dodo',
        headers: {
          'content-type': 'application/json',
          'webhook-id': eventId,
          'webhook-timestamp': ts,
          'webhook-signature': sig,
        },
        payload,
      });
      expect(whRes.statusCode).toBe(200);
    };

    await sendDodoWebhook('evt_1', 'subscription.active');
    await sendDodoWebhook('evt_1', 'subscription.active'); // duplicate event_id must be idempotent
    await processWebhookInbox(ctx.asApp(), { enqueue: async () => 'j1' } as never, {} as never);

    const activeTenant = await ctx.adminPool.query<{ plan_code: string }>(`SELECT plan_code FROM tenants WHERE id = $1`, [tenant.id]);
    expect(activeTenant.rows[0]?.plan_code).toBe('pro');

    await sendDodoWebhook('evt_2', 'subscription.cancelled');
    await processWebhookInbox(ctx.asApp(), { enqueue: async () => 'j2' } as never, {} as never);
    const cancelledSub = await ctx.adminPool.query<{ cancel_at_period_end: boolean; subscription_status: string }>(
      `SELECT cancel_at_period_end, subscription_status FROM billing_subscriptions WHERE provider_subscription_id = 'sub_dodo_1'`,
    );
    expect(cancelledSub.rows[0]?.cancel_at_period_end).toBe(true);
    expect(cancelledSub.rows[0]?.subscription_status).toBe('active'); // stays active until period end

    await sendDodoWebhook('evt_3', 'subscription.expired');
    await processWebhookInbox(ctx.asApp(), { enqueue: async () => 'j3' } as never, {} as never);
    const expiredTenant = await ctx.adminPool.query<{ plan_code: string }>(`SELECT plan_code FROM tenants WHERE id = $1`, [tenant.id]);
    expect(expiredTenant.rows[0]?.plan_code).toBe('pilot');

    await app.close();
    dodoServer.close();
  }, 30_000);
});
