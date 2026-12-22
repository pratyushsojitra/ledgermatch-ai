import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type pg from 'pg';

export interface SessionPayload {
  sessionId?: string;
  userId: string;
  membershipId: string;
  tenantId: string;
  email: string;
  role: string;
  emailVerifiedAt?: string | null;
  totpEnabled?: boolean;
  exp: number;
}

function hashSessionToken(rawToken: string): Buffer {
  return createHash('sha256').update(rawToken, 'utf8').digest();
}

export function computeCsrfToken(sessionId: string, secret: string): string {
  return createHmac('sha256', secret).update(`csrf:${sessionId}`).digest('base64url');
}

export function verifyCsrfToken(
  sessionId: string,
  headerToken: string | undefined,
  cookieToken: string | undefined,
  secret: string,
): boolean {
  if (!headerToken || !cookieToken) return false;
  const expected = computeCsrfToken(sessionId, secret);
  const a = Buffer.from(headerToken, 'utf8');
  const b = Buffer.from(cookieToken, 'utf8');
  const c = Buffer.from(expected, 'utf8');
  return a.length === c.length && b.length === c.length && timingSafeEqual(a, c) && timingSafeEqual(b, c);
}

export async function createServerSession(
  pool: pg.Pool,
  input: {
    userId: string;
    membershipId: string;
    tenantId: string;
    ttlMs?: number;
  },
): Promise<{ rawToken: string; sessionId: string }> {
  const rawToken = randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + (input.ttlMs ?? 7 * 24 * 3600 * 1000));
  const res = await pool.query<{ id: string }>(
    `INSERT INTO sessions (token_hash, user_id, membership_id, tenant_id, expires_at)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [tokenHash, input.userId, input.membershipId, input.tenantId, expiresAt],
  );
  return { rawToken, sessionId: res.rows[0]!.id };
}

export async function verifyServerSession(
  pool: pg.Pool,
  rawToken: string,
): Promise<SessionPayload | null> {
  const tokenHash = hashSessionToken(rawToken);
  const res = await pool.query<{
    session_id: string;
    user_id: string;
    membership_id: string;
    tenant_id: string;
    email: string;
    role: string;
    email_verified_at: string | null;
    has_totp: boolean;
    expires_at: string;
  }>(
    `SELECT session_id, user_id, membership_id, tenant_id, email, role,
            email_verified_at::text, has_totp, expires_at::text
     FROM auth_verify_session($1)`,
    [tokenHash],
  );
  const row = res.rows[0];
  if (!row) return null;

  void pool.query('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [row.session_id]).catch(() => {});

  return {
    sessionId: row.session_id,
    userId: row.user_id,
    membershipId: row.membership_id,
    tenantId: row.tenant_id,
    email: row.email,
    role: row.role,
    emailVerifiedAt: row.email_verified_at,
    totpEnabled: row.has_totp,
    exp: new Date(row.expires_at).getTime(),
  };
}

export async function revokeServerSession(pool: pg.Pool, rawToken: string): Promise<void> {
  await pool.query('UPDATE sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL', [
    hashSessionToken(rawToken),
  ]);
}

export async function revokeAllUserSessions(pool: pg.Pool, userId: string): Promise<void> {
  await pool.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [
    userId,
  ]);
}

export async function revokeMembershipSessions(pool: pg.Pool, membershipId: string): Promise<void> {
  await pool.query('UPDATE sessions SET revoked_at = now() WHERE membership_id = $1 AND revoked_at IS NULL', [
    membershipId,
  ]);
}

export async function revokeAllTenantSessions(pool: pg.Pool, tenantId: string): Promise<void> {
  await pool.query('UPDATE sessions SET revoked_at = now() WHERE tenant_id = $1 AND revoked_at IS NULL', [
    tenantId,
  ]);
}

/** @deprecated Legacy signed tokens kept only for test compatibility behind ALLOW_LEGACY_SIGNED_SESSIONS. */
export function signSessionToken(payload: SessionPayload, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string, secret: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = createHmac('sha256', secret).update(encoded).digest('base64url');
  const bufA = Buffer.from(sig, 'utf8');
  const bufB = Buffer.from(expectedSig, 'utf8');
  if (bufA.length !== bufB.length || !timingSafeEqual(bufA, bufB)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.exp || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}
