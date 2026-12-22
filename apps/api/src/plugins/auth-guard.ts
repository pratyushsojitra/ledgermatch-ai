import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { decryptSecret } from '@ledgermatch/infrastructure';
import {
  verifyCsrfToken,
  verifyServerSession,
  verifySessionToken,
  type SessionPayload,
} from '../auth/session.js';
import { verifyTotpCode } from '../auth/totp.js';

const UuidSchema = z.string().uuid();

declare module 'fastify' {
  interface FastifyRequest {
    session?: SessionPayload;
  }
}

export function assertUuidParam(value: unknown, fieldName = 'id'): string {
  const parsed = UuidSchema.safeParse(value);
  if (!parsed.success) {
    const err = new Error(`Invalid UUID format for ${fieldName}`) as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }
  return parsed.data;
}

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function verifyRequestOrigin(request: FastifyRequest, webOrigin: string): boolean {
  const expectedOrigin = new URL(webOrigin).origin;
  const origin = request.headers.origin;
  if (typeof origin === 'string' && origin.length > 0) {
    return origin === expectedOrigin;
  }
  const secFetchSite = request.headers['sec-fetch-site'];
  if (secFetchSite === 'same-origin' || secFetchSite === 'same-site') {
    return true;
  }
  const referer = request.headers.referer;
  if (typeof referer === 'string' && referer.length > 0) {
    try {
      return new URL(referer).origin === expectedOrigin;
    } catch {
      return false;
    }
  }
  return false;
}

export type RequireAuthHandler = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

/**
 * Shared authentication + CSRF Origin + double-submit CSRF token preHandler.
 * Must be created once in app.ts/server.ts with `{ pool, jwtSecret, webOrigin }` and injected into all route modules.
 */
export function makeRequireAuth(
  jwtSecret: string,
  opts: {
    pool?: pg.Pool;
    webOrigin: string;
    nodeEnv?: string;
    allowLegacySignedSessions?: boolean;
  },
): RequireAuthHandler {
  const nodeEnv = opts.nodeEnv ?? process.env.NODE_ENV ?? 'development';
  const allowLegacy =
    opts.allowLegacySignedSessions ??
    (nodeEnv !== 'production' && process.env.ALLOW_LEGACY_SIGNED_SESSIONS === 'true');

  return async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
    const isStateChanging = STATE_CHANGING_METHODS.has(request.method.toUpperCase());
    if (isStateChanging && !verifyRequestOrigin(request, opts.webOrigin)) {
      return reply.code(403).send({ error: 'CSRF_ORIGIN_MISMATCH' });
    }

    const token =
      request.cookies['__Host-lm_session'] ?? request.cookies['lm_session'];
    if (!token) {
      return reply.code(401).send({ error: 'UNAUTHENTICATED' });
    }

    let session: SessionPayload | null = null;
    if (token.includes('.')) {
      if (nodeEnv === 'production' || !allowLegacy) {
        return reply.code(401).send({ error: 'INVALID_OR_EXPIRED_SESSION' });
      }
      session = verifySessionToken(token, jwtSecret);
    } else if (opts.pool) {
      session = await verifyServerSession(opts.pool, token);
    }

    if (!session) {
      return reply.code(401).send({ error: 'INVALID_OR_EXPIRED_SESSION' });
    }

    if (isStateChanging && session.sessionId) {
      const headerCsrf = request.headers['x-csrf-token'];
      const cookieCsrf = request.cookies['lm_csrf'];
      if (
        !verifyCsrfToken(
          session.sessionId,
          typeof headerCsrf === 'string' ? headerCsrf : undefined,
          cookieCsrf,
          jwtSecret,
        )
      ) {
        return reply.code(403).send({ error: 'CSRF_TOKEN_MISMATCH' });
      }
    }

    request.session = session;
  };
}

export function requireRole(allowedRoles: ReadonlyArray<string>) {
  return async function roleGuard(request: FastifyRequest, reply: FastifyReply) {
    const role = request.session?.role;
    if (!role || !allowedRoles.includes(role)) {
      return reply.code(403).send({ error: 'FORBIDDEN_ROLE' });
    }
  };
}

export async function requireEmailVerified(request: FastifyRequest, reply: FastifyReply) {
  if (!request.session?.emailVerifiedAt) {
    return reply.code(403).send({ error: 'EMAIL_NOT_VERIFIED' });
  }
}

export function makeRequireTotpStepUp(pool: pg.Pool, encryptionKeyBase64: string): RequireAuthHandler {
  return async function requireTotpStepUp(request: FastifyRequest, reply: FastifyReply) {
    const session = request.session;
    if (!session?.totpEnabled) return;

    const headerCode = request.headers['x-totp-code'];
    let code = typeof headerCode === 'string' ? headerCode.trim() : '';
    if (!code && request.body) {
      try {
        const raw = Buffer.isBuffer(request.body) ? request.body.toString('utf8') : JSON.stringify(request.body);
        const parsed = JSON.parse(raw || '{}') as Record<string, unknown>;
        if (typeof parsed['totpCode'] === 'string') code = parsed['totpCode'].trim();
      } catch {
        // ignore
      }
    }
    if (!code) {
      return reply.code(403).send({ error: 'TOTP_STEP_UP_REQUIRED' });
    }

    const res = await pool.query<{ totp_secret_ciphertext: Buffer | null; totp_secret_key_version: string | null }>(
      `SELECT totp_secret_ciphertext, totp_secret_key_version FROM auth_get_totp_secret($1)`,
      [session.membershipId],
    );
    const cipher = res.rows[0]?.totp_secret_ciphertext;
    if (!cipher) return;

    const secret = decryptSecret(
      { ciphertext: cipher, keyVersion: res.rows[0]?.totp_secret_key_version ?? 'v1' },
      encryptionKeyBase64,
    );
    if (verifyTotpCode(secret, code)) return;

    const codeHash = createHash('sha256').update(code, 'utf8').digest();
    const rec = await pool.query<{ auth_consume_recovery_code: boolean }>(
      `SELECT auth_consume_recovery_code($1, $2)`,
      [session.membershipId, codeHash],
    );
    if (rec.rows[0]?.auth_consume_recovery_code) return;

    return reply.code(403).send({ error: 'TOTP_STEP_UP_REQUIRED' });
  };
}
