import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { buildApiApp } from '../../apps/api/src/app.js';
import { hashPasswordAsync } from '../../apps/api/src/auth/password.js';
import type { EmailMessage, EmailProvider } from '../../apps/api/src/auth/email-provider.js';
import { LocalArtifactStore, PostgresIntegrationsRepository } from '@ledgermatch/infrastructure';

describe('Payable SaaS End-to-End Flows (real Postgres RLS)', () => {
  let ctx: IntegrationContext;
  let artifacts: LocalArtifactStore;

  beforeAll(async () => {
    ctx = await createIntegrationDb();
    artifacts = new LocalArtifactStore(join(tmpdir(), `lm-it-payable-${Date.now()}`));
  }, 30_000);

  afterAll(async () => {
    await ctx?.teardown();
  });

  it('supports QBO status disconnect, policies, line edit re-reconcile, team invite + maker-checker bulk approve, dispute log, CSV export, and 404 PDF fallback', async () => {
    const sentEmails: EmailMessage[] = [];
    const memoryEmailProvider: EmailProvider = {
      async send(msg) {
        sentEmails.push(msg);
      },
    };

    const app = await buildApiApp({
      pool: ctx.asApp(),
      jwtSecret: 'test_jwt_secret_key_at_least_32_characters_long',
      webOrigin: 'http://localhost:3000',
      nodeEnv: 'test',
      encryptionKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      artifacts,
      emailProvider: memoryEmailProvider,
    });

    const t = await ctx.seedTenant({ name: 'Payable CPA Firm', planCode: 'pilot', requireSecondApprover: true });
    const c = await ctx.seedClient(t.id, { displayName: 'Acme Corp', defaultCurrency: 'USD' });
    const v = await ctx.seedVendor(t.id, c.id, { name: 'Acme Industrial Supply', currency: 'USD' });
    const po = await ctx.seedPo({
      tenantId: t.id,
      clientId: c.id,
      vendorId: v.id,
      poNumber: 'PO-9001',
      currency: 'USD',
      lines: [{ lineNo: 1, itemCode: 'VALVE-1', description: 'Steel Valve', orderedQty: '10', uom: 'each', unitPriceMinor: 5000n }],
    });
    await ctx.seedReceipt({
      tenantId: t.id,
      clientId: c.id,
      poId: po.poId,
      poLineId: po.lineIds[0]!,
      receivedQty: '10',
      acceptedQty: '10',
      uom: 'each',
    });

    const ownerPw = await hashPasswordAsync('OwnerPass123!');
    const owner = await ctx.seedUserMembership({
      tenantId: t.id,
      email: 'owner.payable@example.com',
      role: 'owner',
      passwordHash: ownerPw,
      clientIds: [c.id],
    });
    await ctx.adminPool.query(`UPDATE tenant_memberships SET email_verified_at = now() WHERE id = $1`, [
      owner.membershipId,
    ]);

    // 1. QBO status reflects active vs disconnected
    const intRepo = new PostgresIntegrationsRepository(ctx.asApp());
    await intRepo.saveQboConnection({
      tenantId: t.id,
      membershipId: owner.membershipId,
      clientId: c.id,
      realmId: '99112233',
      accessToken: 'test-access-token',
      refreshToken: 'test-refresh-token',
      expiresInSeconds: 3600,
      encryptionKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      keyVersion: 'v1',
    });

    const ownerLogin = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'owner.payable@example.com', password: 'OwnerPass123!' }),
    });
    expect(ownerLogin.statusCode).toBe(200);
    const ownerSess = ownerLogin.cookies.find((ck) => ck.name === 'lm_session')!.value;
    const ownerCsrf = ownerLogin.cookies.find((ck) => ck.name === 'lm_csrf')!.value;

    const qboActive = await app.inject({
      method: 'GET',
      url: `/v1/qbo/status?clientId=${c.id}`,
      cookies: { lm_session: ownerSess, lm_csrf: ownerCsrf },
    });
    expect(qboActive.statusCode).toBe(200);
    expect((qboActive.json() as { connected: boolean }).connected).toBe(true);

    const qboDisc = await app.inject({
      method: 'POST',
      url: '/v1/qbo/disconnect',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-csrf-token': ownerCsrf },
      cookies: { lm_session: ownerSess, lm_csrf: ownerCsrf },
      payload: JSON.stringify({ clientId: c.id }),
    });
    expect(qboDisc.statusCode).toBe(200);

    const qboAfterDisc = await app.inject({
      method: 'GET',
      url: `/v1/qbo/status?clientId=${c.id}`,
      cookies: { lm_session: ownerSess, lm_csrf: ownerCsrf },
    });
    expect((qboAfterDisc.json() as { connected: boolean }).connected).toBe(false);

    // 2. Policies GET/PUT with UOM alias & maker-checker settings
    const putPol = await app.inject({
      method: 'PUT',
      url: '/v1/policies',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-csrf-token': ownerCsrf },
      cookies: { lm_session: ownerSess, lm_csrf: ownerCsrf },
      payload: JSON.stringify({
        clientId: c.id,
        maxPriceVarianceBps: 0,
        allowShippingWithoutPo: false,
        maxShippingPctOfSubtotal: 500,
        autoApproveMatched: false,
        requireSecondApprover: true,
        uomAliases: [{ alias: 'pieces', canonicalUom: 'each' }],
      }),
    });
    expect(putPol.statusCode).toBe(200);

    const getPol = await app.inject({
      method: 'GET',
      url: `/v1/policies?clientId=${c.id}`,
      cookies: { lm_session: ownerSess, lm_csrf: ownerCsrf },
    });
    expect(getPol.statusCode).toBe(200);
    const polBody = getPol.json() as {
      policy: { max_price_variance_bps: number } | null;
      tenantSettings: { auto_approve_matched: boolean; require_second_approver: boolean };
      uomAliases: Array<{ alias: string; canonical_uom: string }>;
    };
    expect(polBody.policy?.max_price_variance_bps).toBe(0);
    expect(polBody.tenantSettings.require_second_approver).toBe(true);
    expect(polBody.uomAliases.some((u) => u.alias === 'pieces' && u.canonical_uom === 'each')).toBe(true);

    // 3. Reconcile invoice with price variance -> needs_review, test PDF 404, dispute-sent, then PATCH lines -> ready_to_approve
    const recRes = await app.inject({
      method: 'POST',
      url: '/v1/invoices/reconcile',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-csrf-token': ownerCsrf },
      cookies: { lm_session: ownerSess, lm_csrf: ownerCsrf },
      payload: JSON.stringify({
        clientId: c.id,
        filename: 'inv-9001.pdf',
        vendorName: 'Acme Industrial Supply',
        invoiceNumber: 'INV-9001',
        invoiceDate: '2026-12-20',
        currency: 'USD',
        poNumber: 'PO-9001',
        subtotalMinor: 60000,
        taxMinor: 0,
        shippingMinor: 0,
        discountMinor: 0,
        totalMinor: 60000,
        lines: [
          {
            lineNo: 1,
            itemCode: 'VALVE-1',
            description: 'Steel Valve',
            quantity: '10',
            uom: 'each',
            unitPriceMinor: 6000,
            lineTotalMinor: 60000,
          },
        ],
      }),
    });
    expect(recRes.statusCode).toBe(201);
    const recBody = recRes.json() as { invoiceId: string; decision: { kind: string } };
    const invId = recBody.invoiceId;
    expect(recBody.decision.kind).toBe('exception');

    const pdfMissing = await app.inject({
      method: 'GET',
      url: `/v1/invoices/${invId}/pdf`,
      cookies: { lm_session: ownerSess, lm_csrf: ownerCsrf },
    });
    expect(pdfMissing.statusCode).toBe(404);

    const dispRes = await app.inject({
      method: 'POST',
      url: `/v1/invoices/${invId}/dispute-sent`,
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-csrf-token': ownerCsrf },
      cookies: { lm_session: ownerSess, lm_csrf: ownerCsrf },
      payload: JSON.stringify({ note: 'Emailed AP dispute' }),
    });
    expect(dispRes.statusCode).toBe(200);

    const detRes = await app.inject({
      method: 'GET',
      url: `/v1/invoices/${invId}`,
      cookies: { lm_session: ownerSess, lm_csrf: ownerCsrf },
    });
    const det = detRes.json() as { status: string; lines: Array<{ id: string }>; auditLogs: Array<{ action: string }> };
    expect(det.status).toBe('needs_review');
    expect(det.auditLogs.some((a) => a.action === 'vendor_dispute_sent')).toBe(true);
    const lineId = det.lines[0]!.id;

    // Fix price to 5000 minor ($50.00) -> auto re-reconciles to ready_to_approve
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/v1/invoices/${invId}/lines`,
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-csrf-token': ownerCsrf },
      cookies: { lm_session: ownerSess, lm_csrf: ownerCsrf },
      payload: JSON.stringify({ lines: [{ id: lineId, unitPriceMinor: 5000 }] }),
    });
    expect(patchRes.statusCode).toBe(200);
    const patchBody = patchRes.json() as { totalMinor: number; status: string };
    expect(patchBody.totalMinor).toBe(50000);
    expect(patchBody.status).toBe('ready_to_approve');

    // Explicit re-reconcile endpoint also succeeds
    const reRec = await app.inject({
      method: 'POST',
      url: `/v1/invoices/${invId}/reconcile`,
      headers: { origin: 'http://localhost:3000', 'x-csrf-token': ownerCsrf },
      cookies: { lm_session: ownerSess, lm_csrf: ownerCsrf },
    });
    expect(reRec.statusCode).toBe(200);

    // 4. Owner (uploader) cannot bulk-approve own invoice due to require_second_approver
    const selfBulk = await app.inject({
      method: 'POST',
      url: '/v1/invoices/bulk-approve',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-csrf-token': ownerCsrf },
      cookies: { lm_session: ownerSess, lm_csrf: ownerCsrf },
      payload: JSON.stringify({ invoiceIds: [invId] }),
    });
    expect(selfBulk.statusCode).toBe(200);
    const selfBulkBody = selfBulk.json() as { approvedIds: string[]; skippedIds: string[] };
    expect(selfBulkBody.approvedIds).toHaveLength(0);
    expect(selfBulkBody.skippedIds).toContain(invId);

    // 5. Invite second approver (admin), consume password reset token, login, and bulk-approve
    const inviteRes = await app.inject({
      method: 'POST',
      url: '/v1/team',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-csrf-token': ownerCsrf },
      cookies: { lm_session: ownerSess, lm_csrf: ownerCsrf },
      payload: JSON.stringify({
        email: 'second.approver@example.com',
        fullName: 'Second Approver',
        role: 'admin',
      }),
    });
    expect(inviteRes.statusCode).toBe(201);
    const inviteMail = sentEmails.find((m) => m.to === 'second.approver@example.com');
    expect(inviteMail?.token).toBeTruthy();

    const setPwRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/reset-password',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ token: inviteMail!.token!, newPassword: 'SecondPass123!' }),
    });
    expect(setPwRes.statusCode).toBe(200);

    const secondLogin = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'second.approver@example.com', password: 'SecondPass123!' }),
    });
    expect(secondLogin.statusCode).toBe(200);
    const secSess = secondLogin.cookies.find((ck) => ck.name === 'lm_session')!.value;
    const secCsrf = secondLogin.cookies.find((ck) => ck.name === 'lm_csrf')!.value;

    const bulkApprove = await app.inject({
      method: 'POST',
      url: '/v1/invoices/bulk-approve',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-csrf-token': secCsrf },
      cookies: { lm_session: secSess, lm_csrf: secCsrf },
      payload: JSON.stringify({ invoiceIds: [invId] }),
    });
    expect(bulkApprove.statusCode).toBe(200);
    expect((bulkApprove.json() as { approvedIds: string[] }).approvedIds).toContain(invId);

    // 6. Export approved bills CSV (verifies iso_currencies bigint formatting -> 500.00)
    const csvRes = await app.inject({
      method: 'GET',
      url: `/v1/invoices/export-csv?clientId=${c.id}`,
      cookies: { lm_session: secSess, lm_csrf: secCsrf },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.body).toContain('INV-9001');
    expect(csvRes.body).toContain('500.00');

    await app.close();
  }, 45_000);
});
