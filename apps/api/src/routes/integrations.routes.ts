import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PostgresIntegrationsRepository } from '@ledgermatch/infrastructure';
import { assertUuidParam, makeRequireAuth } from '../plugins/auth-guard.js';

function parseJsonBody<T>(raw: unknown, schema: z.ZodSchema<T>): T {
  const buf = Buffer.isBuffer(raw) ? raw.toString('utf8') : JSON.stringify(raw ?? {});
  return schema.parse(JSON.parse(buf || '{}'));
}

export async function registerIntegrationRoutes(
  app: FastifyInstance,
  deps: {
    integrationsRepo: PostgresIntegrationsRepository;
    jwtSecret: string;
    qboClientId: string;
    qboRedirectUri: string;
  },
) {
  const requireAuth = makeRequireAuth(deps.jwtSecret);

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
      connected: Boolean(conn),
      connection: conn,
    });
  });

  app.get('/v1/qbo/connect-url', { preHandler: [requireAuth] }, async (request, reply) => {
    const query = request.query as { clientId?: unknown };
    const clientId = assertUuidParam(query.clientId, 'clientId');
    if (!deps.qboClientId || deps.qboClientId === 'your-qbo-client-id') {
      return reply.code(400).send({ error: 'QBO_CLIENT_ID_NOT_CONFIGURED' });
    }
    const state = Buffer.from(
      JSON.stringify({ tenantId: request.session!.tenantId, clientId }),
      'utf8',
    ).toString('base64url');
    const url = new URL('https://appcenter.intuit.com/connect/oauth2');
    url.searchParams.set('client_id', deps.qboClientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'com.intuit.quickbooks.accounting');
    url.searchParams.set('redirect_uri', deps.qboRedirectUri);
    url.searchParams.set('state', state);
    return reply.code(200).send({ url: url.toString() });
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
}
