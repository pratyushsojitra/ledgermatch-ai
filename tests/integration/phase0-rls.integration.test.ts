import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';

describe('Phase 0: Real-DB Integration Harness & Fail-Closed RLS', () => {
  let ctx: IntegrationContext;

  beforeAll(async () => {
    ctx = await createIntegrationDb();
    const t = await ctx.seedTenant({ name: 'Tenant Alpha' });
    const c = await ctx.seedClient(t.id);
    await ctx.seedVendor(t.id, c.id, { name: 'Alpha Vendor' });
  });

  afterAll(async () => {
    await ctx.teardown();
  });

  it('enforces NOBYPASSRLS on ledgermatch_app and returns 0 rows when no tenant context is set', async () => {
    const roleCheck = await ctx.adminPool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'ledgermatch_app'`,
    );
    expect(roleCheck.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });

    const app = ctx.asApp();
    const tenantsRes = await app.query('SELECT id FROM tenants');
    const vendorsRes = await app.query('SELECT id FROM vendors');
    const invoicesRes = await app.query('SELECT id FROM invoices');

    expect(tenantsRes.rowCount).toBe(0);
    expect(vendorsRes.rowCount).toBe(0);
    expect(invoicesRes.rowCount).toBe(0);
  });
});
