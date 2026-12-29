import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import {
  encryptSecret,
  type PostgresIntegrationsRepository,
} from '@ledgermatch/infrastructure';
import {
  assertUuidParam,
  requireEmailVerified,
  requireRole,
  type RequireAuthHandler,
} from '../plugins/auth-guard.js';

function parseJsonBody<T>(raw: unknown, schema: z.ZodSchema<T>): T {
  let parsed: unknown;
  try {
    const buf = Buffer.isBuffer(raw) ? raw.toString('utf8') : JSON.stringify(raw ?? {});
    parsed = JSON.parse(buf || '{}');
  } catch {
    const err = new Error('INVALID_JSON_BODY') as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }
  return schema.parse(parsed);
}

function signState(payloadB64: string, secret: string): string {
  return createHmac('sha256', secret).update(payloadB64).digest('base64url');
}

export async function registerIntegrationRoutes(
  app: FastifyInstance,
  deps: {
    pool: pg.Pool;
    integrationsRepo: PostgresIntegrationsRepository;
    jwtSecret: string;
    requireAuth: RequireAuthHandler;
    requireTotpStepUp?: RequireAuthHandler;
    qboClientId: string;
    qboClientSecret: string;
    qboRedirectUri: string;
    encryptionKeyBase64: string;
    encryptionKeyVersion: string;
  },
) {
  const { requireAuth } = deps;
  const stepUpAdminHandlers = deps.requireTotpStepUp
    ? [requireAuth, requireRole(['owner', 'admin']), deps.requireTotpStepUp]
    : [requireAuth, requireRole(['owner', 'admin'])];
  const qboConnectHandlers = deps.requireTotpStepUp
    ? [requireAuth, requireEmailVerified, deps.requireTotpStepUp]
    : [requireAuth, requireEmailVerified];

  app.get('/v1/qbo/status', { preHandler: [requireAuth] }, async (request, reply) => {
    const query = request.query as { clientId?: unknown };
    const clientId = assertUuidParam(query.clientId, 'clientId');
    const session = request.session!;
    const conn = await deps.integrationsRepo.getQboStatus(
      session.tenantId,
      session.membershipId,
      clientId,
    );
    return reply.code(200).send({
      connected: Boolean(conn && conn['connection_status'] === 'active'),
      connection: conn,
    });
  });

  app.get('/v1/qbo/connect-url', { preHandler: qboConnectHandlers }, async (request, reply) => {
    const query = request.query as { clientId?: unknown };
    const clientId = assertUuidParam(query.clientId, 'clientId');
    if (!deps.qboClientId || deps.qboClientId === 'your-qbo-client-id') {
      return reply.code(400).send({ error: 'QBO_CLIENT_ID_NOT_CONFIGURED' });
    }

    const nonce = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + 10 * 60_000);
    await deps.pool.query(
      `INSERT INTO qbo_oauth_states (nonce, tenant_id, user_id, client_id, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [nonce, request.session!.tenantId, request.session!.userId, clientId, expiresAt],
    );

    const payloadB64 = Buffer.from(
      JSON.stringify({ nonce, exp: expiresAt.getTime() }),
      'utf8',
    ).toString('base64url');
    const sig = signState(payloadB64, deps.jwtSecret);
    const state = `${payloadB64}.${sig}`;

    const url = new URL('https://appcenter.intuit.com/connect/oauth2');
    url.searchParams.set('client_id', deps.qboClientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'com.intuit.quickbooks.accounting');
    url.searchParams.set('redirect_uri', deps.qboRedirectUri);
    url.searchParams.set('state', state);
    return reply.code(200).send({ url: url.toString() });
  });

  app.get('/v1/qbo/callback', { preHandler: [requireAuth] }, async (request, reply) => {
    const query = request.query as { code?: string; state?: string; realmId?: string };
    if (!query.code || !query.state || !query.realmId) {
      return reply.code(400).send({ error: 'MISSING_QBO_CALLBACK_PARAMS' });
    }

    const [payloadB64, sig] = query.state.split('.');
    if (!payloadB64 || !sig) {
      return reply.code(400).send({ error: 'INVALID_QBO_STATE' });
    }
    const expectedSig = signState(payloadB64, deps.jwtSecret);
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return reply.code(401).send({ error: 'INVALID_QBO_STATE_SIGNATURE' });
    }

    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      nonce: string;
      exp: number;
    };
    if (Date.now() > decoded.exp) {
      return reply.code(400).send({ error: 'EXPIRED_QBO_STATE' });
    }

    const stateRes = await deps.pool.query<{
      tenant_id: string;
      user_id: string;
      client_id: string;
    }>(
      `DELETE FROM qbo_oauth_states
       WHERE nonce = $1 AND expires_at > now()
       RETURNING tenant_id, user_id, client_id`,
      [decoded.nonce],
    );
    const stateRow = stateRes.rows[0];
    if (
      !stateRow ||
      stateRow.user_id !== request.session!.userId ||
      stateRow.tenant_id !== request.session!.tenantId
    ) {
      return reply.code(401).send({ error: 'QBO_STATE_MISMATCH_OR_REUSED' });
    }

    const basic = Buffer.from(`${deps.qboClientId}:${deps.qboClientSecret}`).toString('base64');
    const tokController = new AbortController();
    const tokTimer = setTimeout(() => tokController.abort(), 15_000);
    let tokRes: Response;
    try {
      tokRes = await fetch('https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        signal: tokController.signal,
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: query.code,
          redirect_uri: deps.qboRedirectUri,
        }),
      });
    } finally {
      clearTimeout(tokTimer);
    }
    if (!tokRes.ok) {
      return reply.code(502).send({ error: 'QBO_TOKEN_EXCHANGE_FAILED' });
    }
    const tokens = (await tokRes.json()) as {
      access_token: string;
      refresh_token: string;
      expires_in?: number;
    };

    await deps.integrationsRepo.saveQboConnection({
      tenantId: stateRow.tenant_id,
      membershipId: request.session!.membershipId,
      clientId: stateRow.client_id,
      realmId: query.realmId,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresInSeconds: tokens.expires_in ?? 3600,
      encryptionKeyBase64: deps.encryptionKeyBase64,
      keyVersion: deps.encryptionKeyVersion,
    });

    return reply.code(200).send({ connected: true, clientId: stateRow.client_id, realmId: query.realmId });
  });

  app.post('/v1/qbo/disconnect', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parseJsonBody(request.body, z.object({ clientId: z.string().uuid() }));
    await deps.integrationsRepo.disconnectQboConnection(
      request.session!.tenantId,
      request.session!.membershipId,
      body.clientId,
    );
    return reply.code(200).send({ disconnected: true });
  });

  app.post('/v1/invoices/:id/qbo-sync', { preHandler: [requireAuth] }, async (request, reply) => {
    const params = request.params as { id?: unknown };
    const invoiceId = assertUuidParam(params.id, 'id');
    const body = parseJsonBody(
      request.body,
      z.object({ idempotencyKey: z.string().min(4).max(120) }),
    );
    const session = request.session!;
    try {
      const res = await deps.integrationsRepo.queueQboBillSync(
        session.tenantId,
        session.membershipId,
        session.userId,
        invoiceId,
        body.idempotencyKey,
      );
      return reply.code(202).send(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'QBO_SYNC_ERROR';
      if (msg === 'INVOICE_NOT_FOUND') return reply.code(404).send({ error: msg });
      if (msg === 'ONLY_APPROVED_INVOICES_CAN_SYNC' || msg === 'QBO_NOT_CONNECTED') {
        return reply.code(400).send({ error: msg });
      }
      throw err;
    }
  });

  app.get('/v1/billing/status', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.session!;
    const status = await deps.integrationsRepo.getBillingStatus(session.tenantId);
    return reply.code(200).send(status);
  });

  app.get('/v1/billing/usage', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.session!;
    const usage = await deps.integrationsRepo.getBillingUsage(session.tenantId);
    return reply.code(200).send(usage);
  });

  app.post(
    '/v1/billing/checkout',
    { preHandler: stepUpAdminHandlers },
    async (request, reply) => {
      const session = request.session!;
      const body = parseJsonBody(
        request.body,
        z.object({
          planCode: z.enum(['starter', 'pro', 'enterprise']),
          returnUrl: z.string().url().optional(),
        }),
      );

      const dodoApiUrl =
        process.env.DODO_API_URL ??
        (process.env.DODO_ENV === 'live'
          ? 'https://live.dodopayments.com'
          : 'https://test.dodopayments.com');
      const dodoApiKey = process.env.DODO_API_KEY ?? '';
      if (!dodoApiKey) {
        return reply.code(503).send({ error: 'DODO_API_KEY_NOT_CONFIGURED' });
      }

      const productMap: Record<string, string | undefined> = {
        starter: process.env.DODO_PRODUCT_STARTER_ID,
        pro: process.env.DODO_PRODUCT_PRO_ID,
        enterprise: process.env.DODO_PRODUCT_ENTERPRISE_ID,
      };
      const productId = productMap[body.planCode] ?? `pdt_${body.planCode}_monthly`;

      const res = await fetch(`${dodoApiUrl}/checkouts`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${dodoApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          product_cart: [{ product_id: productId, quantity: 1 }],
          customer: { email: session.email, name: session.email },
          return_url: body.returnUrl ?? `${process.env.WEB_ORIGIN ?? 'http://localhost:3000'}/dashboard?billing=success`,
          metadata: { tenant_id: session.tenantId, plan_code: body.planCode },
        }),
      });
      if (!res.ok) {
        return reply.code(502).send({ error: 'DODO_CHECKOUT_FAILED', status: res.status });
      }
      const data = (await res.json()) as { session_id: string; checkout_url: string };
      await deps.integrationsRepo.createPendingDodoCheckout(session.tenantId, body.planCode, data.session_id);
      return reply.code(200).send({ sessionId: data.session_id, checkoutUrl: data.checkout_url });
    },
  );

  app.post(
    '/v1/billing/portal',
    { preHandler: stepUpAdminHandlers },
    async (request, reply) => {
      const session = request.session!;
      const customerId = await deps.integrationsRepo.getDodoCustomerId(session.tenantId);
      if (!customerId) {
        return reply.code(404).send({ error: 'NO_DODO_CUSTOMER' });
      }
      const dodoApiUrl =
        process.env.DODO_API_URL ??
        (process.env.DODO_ENV === 'live'
          ? 'https://live.dodopayments.com'
          : 'https://test.dodopayments.com');
      const dodoApiKey = process.env.DODO_API_KEY ?? '';
      if (!dodoApiKey) {
        return reply.code(503).send({ error: 'DODO_API_KEY_NOT_CONFIGURED' });
      }

      const res = await fetch(`${dodoApiUrl}/customers/${encodeURIComponent(customerId)}/customer-portal/session`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${dodoApiKey}` },
      });
      if (!res.ok) {
        return reply.code(502).send({ error: 'DODO_PORTAL_FAILED', status: res.status });
      }
      const data = (await res.json()) as { link: string };
      return reply.code(200).send({ link: data.link });
    },
  );
}
