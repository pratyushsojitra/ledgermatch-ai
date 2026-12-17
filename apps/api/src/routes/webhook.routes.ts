import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  verifyQboWebhookSignature,
  verifyStandardWebhookSignature,
  type PostgresIntegrationsRepository,
} from '@ledgermatch/infrastructure';

function verifyMailtrapHmac(rawBody: Buffer, sigHeader: string | undefined, secret: string): boolean {
  if (!sigHeader || !secret) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(sigHeader.trim(), 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function registerWebhookRoutes(
  app: FastifyInstance,
  deps: {
    integrationsRepo: PostgresIntegrationsRepository;
    qboVerifierToken: string;
    mailtrapSecret: string;
    dodoSecret: string;
  },
) {
  app.post('/v1/webhooks/qbo', async (request, reply) => {
    const rawBody = request.body as Buffer;
    const sig = request.headers['intuit-signature'] as string | undefined;

    if (!verifyQboWebhookSignature(rawBody, sig, deps.qboVerifierToken)) {
      return reply.code(401).send({ error: 'INVALID_WEBHOOK_SIGNATURE' });
    }

    const eventId = createHash('sha256').update(rawBody).digest('hex');
    await deps.integrationsRepo.recordVerifiedWebhook({
      provider: 'qbo',
      providerEventId: eventId,
      eventType: 'qbo.event',
      source: 'intuit',
      rawBody,
      headers: request.headers as Record<string, unknown>,
    });

    return reply.code(200).send({ accepted: true });
  });

  app.post('/v1/webhooks/mailtrap', async (request, reply) => {
    const rawBody = request.body as Buffer;
    const sig = request.headers['mailtrap-signature'] as string | undefined;

    if (!verifyMailtrapHmac(rawBody, sig, deps.mailtrapSecret)) {
      return reply.code(401).send({ error: 'INVALID_WEBHOOK_SIGNATURE' });
    }

    const eventId = createHash('sha256').update(rawBody).digest('hex');
    await deps.integrationsRepo.recordVerifiedWebhook({
      provider: 'mailtrap',
      providerEventId: eventId,
      eventType: 'mailtrap.inbound',
      source: 'mailtrap',
      rawBody,
      headers: request.headers as Record<string, unknown>,
    });

    return reply.code(200).send({ accepted: true });
  });

  app.post('/v1/webhooks/dodo', async (request, reply) => {
    const rawBody = request.body as Buffer;
    const webhookId = request.headers['webhook-id'] as string | undefined;
    const webhookTimestamp = request.headers['webhook-timestamp'] as string | undefined;
    const webhookSignature = request.headers['webhook-signature'] as string | undefined;

    if (
      !verifyStandardWebhookSignature(
        rawBody,
        {
          ...(webhookId !== undefined ? { webhookId } : {}),
          ...(webhookTimestamp !== undefined ? { webhookTimestamp } : {}),
          ...(webhookSignature !== undefined ? { webhookSignature } : {}),
        },
        deps.dodoSecret,
      )
    ) {
      return reply.code(401).send({ error: 'INVALID_WEBHOOK_SIGNATURE' });
    }

    await deps.integrationsRepo.recordVerifiedWebhook({
      provider: 'dodo',
      providerEventId: webhookId ?? createHash('sha256').update(rawBody).digest('hex'),
      eventType: 'dodo.subscription',
      source: 'dodo',
      rawBody,
      headers: request.headers as Record<string, unknown>,
    });

    return reply.code(200).send({ accepted: true });
  });
}
