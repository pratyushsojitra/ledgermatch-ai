import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { verifySessionToken, type SessionPayload } from '../auth/session.js';

const UuidSchema = z.string().uuid();

declare module 'fastify' {
  interface FastifyRequest {
    session?: SessionPayload;
  }
}

/**
 * Validates that any URL param or query ID is a strict UUID v4.
 * Prevents SQL/path/URL-parameter tampering before reaching repositories.
 */
export function assertUuidParam(value: unknown, fieldName = 'id'): string {
  const parsed = UuidSchema.safeParse(value);
  if (!parsed.success) {
    const err = new Error(`Invalid UUID format for ${fieldName}`) as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }
  return parsed.data;
}

/**
 * Authentication preHandler for all protected /v1 routes.
 * Fails closed on missing, tampered, or expired session cookies.
 */
export function makeRequireAuth(jwtSecret: string) {
  return async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
    const token = request.cookies['lm_session'];
    if (!token) {
      return reply.code(401).send({ error: 'UNAUTHENTICATED' });
    }
    const session = verifySessionToken(token, jwtSecret);
    if (!session) {
      return reply.code(401).send({ error: 'INVALID_OR_EXPIRED_SESSION' });
    }
    request.session = session;
  };
}
