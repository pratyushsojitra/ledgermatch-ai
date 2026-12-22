import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { buildApiApp } from '../../apps/api/src/app.js';
import { hashPasswordAsync } from '../../apps/api/src/auth/password.js';

let ctx: IntegrationContext;

describe('Item 4: Money handling (no floats) & PO CSV validation (real Postgres)', () => {
  beforeAll(async () => {
    ctx = await createIntegrationDb();
  }, 30_000);

  afterAll(async () => {
    await ctx?.teardown();
  });

  it('parses JPY/KWD/USD from iso_currencies, rejects 1.005/1e3/negative/missing currency, handles 1,234.50 & huge values, and supports allOrNothing', async () => {
    const app = await buildApiApp({
      pool: ctx.asApp(),
      jwtSecret: 'test_jwt_secret_key_at_least_32_characters_long',
      webOrigin: 'http://localhost:3000',
      nodeEnv: 'test',
      encryptionKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    });

    const tenant = await ctx.seedTenant({ name: 'Money Tenant' });
    const client = await ctx.seedClient(tenant.id);
    const pwHash = await hashPasswordAsync('MoneyPass123!');
    const member = await ctx.seedUserMembership({
      tenantId: tenant.id,
      email: 'money@example.com',
      role: 'owner',
      passwordHash: pwHash,
      clientIds: [client.id],
    });
    await ctx.adminPool.query(`UPDATE tenant_memberships SET email_verified_at = now() WHERE id = $1`, [member.membershipId]);

    const loginRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'money@example.com', password: 'MoneyPass123!' }),
    });
    const sessCookie = loginRes.cookies.find((c) => c.name === 'lm_session')!.value;
    const csrfCookie = loginRes.cookies.find((c) => c.name === 'lm_csrf')!.value;

    const csvText = [
      'po_number,vendor_name,currency,line_no,item_code,description,ordered_qty,uom,unit_price',
      'PO-USD-1,Acme,USD,1,SKU1,Standard USD,2,EA,"1,234.50"',
      'PO-JPY-1,Tokyo Co,JPY,1,SKU2,Yen item,3,EA,1500',
      'PO-KWD-1,Kuwait Co,KWD,1,SKU3,Dinar item,2,EA,12.345',
      'PO-HUGE-1,Huge Co,USD,1,SKU4,Huge item,1,EA,9999999999.99',
      'PO-BAD-DEC,Bad Co,USD,1,SKU5,Too many decimals,1,EA,1.005',
      'PO-SCI,Sci Co,USD,1,SKU6,Scientific notation,1,EA,1e3',
      'PO-NEG,Neg Co,USD,1,SKU7,Negative price,1,EA,-10.00',
      'PO-NOCURR,NoCurr Co,,1,SKU8,Missing currency,1,EA,10.00',
    ].join('\n');

    const res = await app.inject({
      method: 'POST',
      url: '/v1/imports/purchase-orders-csv',
      cookies: { lm_session: sessCookie, lm_csrf: csrfCookie },
      headers: { origin: 'http://localhost:3000', 'x-csrf-token': csrfCookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ clientId: client.id, csvText }),
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { imported: number; rejected: Array<{ row: number; reason: string }> };
    expect(body.imported).toBe(4);
    expect(body.rejected).toHaveLength(4);

    // Verify exact bigint minor units & line_total_minor in DB
    const lines = await ctx.withTenant(tenant.id, (c) =>
      c.query<{ po_number: string; currency: string; unit_price_minor: string; line_total_minor: string }>(
        `SELECT po.po_number, po.currency, pli.unit_price_minor::text, pli.line_total_minor::text
         FROM po_line_items pli
         JOIN purchase_orders po ON po.id = pli.purchase_order_id
         ORDER BY po.po_number`,
      ),
    );
    const byPo = new Map(lines.rows.map((r) => [r.po_number, r]));
    expect(byPo.get('PO-USD-1')?.unit_price_minor).toBe('123450');
    expect(byPo.get('PO-USD-1')?.line_total_minor).toBe('246900');
    expect(byPo.get('PO-JPY-1')?.unit_price_minor).toBe('1500');
    expect(byPo.get('PO-JPY-1')?.line_total_minor).toBe('4500');
    expect(byPo.get('PO-KWD-1')?.unit_price_minor).toBe('12345');
    expect(byPo.get('PO-KWD-1')?.line_total_minor).toBe('24690');
    expect(byPo.get('PO-HUGE-1')?.unit_price_minor).toBe('999999999999');

    // allOrNothing mode rejects entire batch if any row fails
    const allOrNothingRes = await app.inject({
      method: 'POST',
      url: '/v1/imports/purchase-orders-csv',
      cookies: { lm_session: sessCookie, lm_csrf: csrfCookie },
      headers: { origin: 'http://localhost:3000', 'x-csrf-token': csrfCookie, 'content-type': 'application/json' },
      payload: JSON.stringify({
        clientId: client.id,
        allOrNothing: true,
        csvText: [
          'po_number,vendor_name,currency,line_no,item_code,description,ordered_qty,uom,unit_price',
          'PO-AON-1,Acme,USD,1,SKU1,Ok,1,EA,10.00',
          'PO-AON-2,Acme,USD,1,SKU2,Bad,1,EA,1.005',
        ].join('\n'),
      }),
    });
    expect(allOrNothingRes.statusCode).toBe(400);
    const aonCheck = await ctx.withTenant(tenant.id, (c) =>
      c.query(`SELECT 1 FROM purchase_orders WHERE po_number = 'PO-AON-1'`),
    );
    expect(aonCheck.rowCount).toBe(0);

    await app.close();
  }, 30_000);
});
