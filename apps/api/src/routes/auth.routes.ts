import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import type { AuthRepositoryPort } from '@ledgermatch/application';
import {
  decryptSecret,
  EmailAlreadyExistsError,
  encryptSecret,
} from '@ledgermatch/infrastructure';
import type { EmailProvider } from '../auth/email-provider.js';
import {
  hashPasswordAsync,
  verifyDummyPasswordAsync,
  verifyPasswordAsync,
} from '../auth/password.js';
import { consumePostgresRateLimit } from '../auth/rate-limit.js';
import {
  computeCsrfToken,
  createServerSession,
  revokeAllUserSessions,
  revokeServerSession,
} from '../auth/session.js';
import {
  buildOtpAuthUri,
  generateTotpSecret,
  verifyTotpCode,
} from '../auth/totp.js';
import {
  requireRole,
  verifyRequestOrigin,
  type RequireAuthHandler,
} from '../plugins/auth-guard.js';

const SignupSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  firmName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(128),
});

const LoginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128),
});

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

function getSessionCookieName(nodeEnv: string): string {
  return nodeEnv === 'production' ? '__Host-lm_session' : 'lm_session';
}

function setSessionCookies(
  reply: FastifyReply,
  rawToken: string,
  sessionId: string,
  jwtSecret: string,
  nodeEnv: string,
): void {
  const isProd = nodeEnv === 'production';
  const sessionCookie = getSessionCookieName(nodeEnv);
  const csrfToken = computeCsrfToken(sessionId, jwtSecret);

  reply.setCookie(sessionCookie, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isProd,
    maxAge: 7 * 24 * 60 * 60,
  });
  reply.setCookie('lm_csrf', csrfToken, {
    httpOnly: false,
    sameSite: 'lax',
    path: '/',
    secure: isProd,
    maxAge: 7 * 24 * 60 * 60,
  });
}

function clearSessionCookies(reply: FastifyReply, nodeEnv: string): void {
  const isProd = nodeEnv === 'production';
  reply.clearCookie(getSessionCookieName(nodeEnv), { path: '/', secure: isProd });
  reply.clearCookie('lm_session', { path: '/' });
  reply.clearCookie('__Host-lm_session', { path: '/', secure: true });
  reply.clearCookie('lm_csrf', { path: '/', secure: isProd });
}

const GOOGLE_OAUTH_COOKIE = 'lm_google_oauth';

interface GoogleOAuthStatePayload {
  state: string;
  codeVerifier: string;
  exp: number;
}

function signGoogleOAuthState(payload: GoogleOAuthStatePayload, secret: string): string {
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(b64).digest('hex');
  return `${b64}.${sig}`;
}

function verifyGoogleOAuthState(
  raw: string | undefined,
  secret: string,
): GoogleOAuthStatePayload | null {
  if (!raw) return null;
  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const [b64, sigHex] = parts;
  if (!b64 || !sigHex) return null;
  const expectedHex = createHmac('sha256', secret).update(b64).digest('hex');
  const a = Buffer.from(sigHex, 'utf8');
  const b = Buffer.from(expectedHex, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8')) as GoogleOAuthStatePayload;
    if (!parsed.state || !parsed.codeVerifier || typeof parsed.exp !== 'number') return null;
    if (Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  deps: {
    pool: pg.Pool;
    authRepo: AuthRepositoryPort;
    jwtSecret: string;
    webOrigin: string;
    nodeEnv: string;
    encryptionKeyBase64: string;
    encryptionKeyVersion: string;
    emailProvider: EmailProvider;
    requireAuth: RequireAuthHandler;
    googleClientId?: string;
    googleClientSecret?: string;
    googleRedirectUri?: string;
  },
) {
  const {
    pool,
    authRepo,
    jwtSecret,
    webOrigin,
    nodeEnv,
    encryptionKeyBase64,
    encryptionKeyVersion,
    emailProvider,
    requireAuth,
    googleClientId = '',
    googleClientSecret = '',
    googleRedirectUri = `${webOrigin}/v1/auth/google/callback`,
  } = deps;

  const googleEnabled = Boolean(googleClientId && googleClientSecret);

  app.get('/v1/auth/providers', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return reply.code(200).send({ googleEnabled });
  });

  app.get('/v1/auth/google', async (_request, reply) => {
    if (!googleEnabled) {
      return reply.code(404).send({ error: 'GOOGLE_OAUTH_NOT_CONFIGURED' });
    }
    const state = randomBytes(24).toString('hex');
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const signed = signGoogleOAuthState(
      { state, codeVerifier, exp: Date.now() + 10 * 60_000 },
      jwtSecret,
    );

    reply.setCookie(GOOGLE_OAUTH_COOKIE, signed, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/v1/auth/google',
      secure: nodeEnv === 'production',
      maxAge: 600,
    });

    const params = new URLSearchParams({
      client_id: googleClientId,
      redirect_uri: googleRedirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    return reply.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  });

  app.get('/v1/auth/google/callback', async (request, reply) => {
    reply.clearCookie(GOOGLE_OAUTH_COOKIE, {
      path: '/v1/auth/google',
      secure: nodeEnv === 'production',
    });

    if (!googleEnabled) {
      return reply.code(404).send({ error: 'GOOGLE_OAUTH_NOT_CONFIGURED' });
    }

    const query = request.query as { code?: string; state?: string; error?: string };
    if (query.error || !query.code || !query.state) {
      return reply.redirect(`${webOrigin}/login?error=google_cancelled`);
    }

    const saved = verifyGoogleOAuthState(request.cookies[GOOGLE_OAUTH_COOKIE], jwtSecret);
    if (!saved) {
      return reply.redirect(`${webOrigin}/login?error=google_state_invalid`);
    }
    const sA = Buffer.from(query.state, 'utf8');
    const sB = Buffer.from(saved.state, 'utf8');
    if (sA.length !== sB.length || !timingSafeEqual(sA, sB)) {
      return reply.redirect(`${webOrigin}/login?error=google_state_invalid`);
    }

    const tokController = new AbortController();
    const tokTimer = setTimeout(() => tokController.abort(), 15_000);
    let tokRes: Response;
    try {
      tokRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: tokController.signal,
        body: new URLSearchParams({
          code: query.code,
          client_id: googleClientId,
          client_secret: googleClientSecret,
          redirect_uri: googleRedirectUri,
          grant_type: 'authorization_code',
          code_verifier: saved.codeVerifier,
        }),
      });
    } catch {
      return reply.redirect(`${webOrigin}/login?error=google_token_failed`);
    } finally {
      clearTimeout(tokTimer);
    }

    if (!tokRes.ok) {
      return reply.redirect(`${webOrigin}/login?error=google_token_failed`);
    }
    const tokens = (await tokRes.json()) as { access_token?: string };
    if (!tokens.access_token) {
      return reply.redirect(`${webOrigin}/login?error=google_token_failed`);
    }

    const infoController = new AbortController();
    const infoTimer = setTimeout(() => infoController.abort(), 15_000);
    let infoRes: Response;
    try {
      infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
        signal: infoController.signal,
      });
    } catch {
      return reply.redirect(`${webOrigin}/login?error=google_userinfo_failed`);
    } finally {
      clearTimeout(infoTimer);
    }
    if (!infoRes.ok) {
      return reply.redirect(`${webOrigin}/login?error=google_userinfo_failed`);
    }

    const userInfo = (await infoRes.json()) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };
    const sub = userInfo.sub?.trim();
    const email = userInfo.email?.trim().toLowerCase();
    if (!sub || !email || userInfo.email_verified !== true) {
      return reply.redirect(`${webOrigin}/login?error=google_email_unverified`);
    }

    let member = await authRepo.findMemberByGoogleSub(sub);
    if (!member) {
      const byEmail = await authRepo.findMemberByEmail(email);
      if (byEmail) {
        if (byEmail.status !== 'active') {
          return reply.redirect(`${webOrigin}/login?error=account_disabled`);
        }
        // Prevent pre-account hijacking: only link Google sub if the existing email was already verified
        if (!byEmail.emailVerifiedAt) {
          return reply.redirect(`${webOrigin}/login?error=verify_existing_account`);
        }
        await authRepo.linkGoogleAccount(byEmail.id, sub);
        member = byEmail;
      } else {
        const fullName = userInfo.name?.trim() || email.split('@')[0] || 'Workspace Owner';
        const firmName = `${fullName}'s Workspace`;
        await authRepo.createGoogleWorkspace({
          firmName,
          fullName,
          email,
          googleSub: sub,
        });
        member = await authRepo.findMemberByGoogleSub(sub);
      }
    }

    if (!member || member.status !== 'active') {
      return reply.redirect(`${webOrigin}/login?error=account_disabled`);
    }

    await pool.query(`SELECT auth_reset_login_attempts($1)`, [member.id]);
    const { rawToken, sessionId } = await createServerSession(pool, {
      userId: member.userId,
      membershipId: member.id,
      tenantId: member.tenantId,
    });
    setSessionCookies(reply, rawToken, sessionId, jwtSecret, nodeEnv);
    return reply.redirect(`${webOrigin}/dashboard`);
  });

  app.post(
    '/v1/auth/signup',
    { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      if (!verifyRequestOrigin(request, webOrigin)) {
        return reply.code(403).send({ error: 'CSRF_ORIGIN_MISMATCH' });
      }
      const input = parseJsonBody(request.body, SignupSchema);

      try {
        const passwordHash = await hashPasswordAsync(input.password);
        const created = await authRepo.createTenantWorkspace({
          firmName: input.firmName,
          fullName: input.fullName,
          email: input.email,
          passwordHash,
        });

        const member = await authRepo.findMemberByEmail(input.email);
        if (!member) {
          return reply.code(500).send({ error: 'SIGNUP_FAILED' });
        }

        const verifyToken = randomBytes(32).toString('base64url');
        const verifyHash = createHash('sha256').update(verifyToken, 'utf8').digest();
        await pool.query(
          `SELECT auth_create_email_verification($1, $2, $3, $4)`,
          [created.tenant.id, member.id, verifyHash, new Date(Date.now() + 24 * 3600_000)],
        );
        let emailSent = false;
        try {
          await emailProvider.send({
            to: member.email,
            subject: 'Verify your LedgerMatch email',
            text: `Verify your email with token: ${verifyToken}`,
            token: verifyToken,
          });
          emailSent = true;
        } catch (mailErr) {
          request.log.warn({ err: mailErr }, 'signup_verification_email_failed');
        }

        const { rawToken, sessionId } = await createServerSession(pool, {
          userId: created.user.id,
          membershipId: member.id,
          tenantId: created.tenant.id,
        });

        setSessionCookies(reply, rawToken, sessionId, jwtSecret, nodeEnv);
        return reply.code(201).send({ ...created, emailSent, emailVerified: false });
      } catch (err) {
        if (err instanceof EmailAlreadyExistsError) {
          return reply.code(409).send({
            error: 'EMAIL_ALREADY_EXISTS',
            message: 'An account with this email already exists. Please sign in instead.',
          });
        }
        throw err;
      }
    },
  );

  app.post(
    '/v1/auth/login',
    { config: { rateLimit: { max: 30, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      if (!verifyRequestOrigin(request, webOrigin)) {
        return reply.code(403).send({ error: 'CSRF_ORIGIN_MISMATCH' });
      }
      const input = parseJsonBody(request.body, LoginSchema);

      const rl = await consumePostgresRateLimit(
        pool,
        `login:${request.ip}:${input.email.toLowerCase()}`,
        25,
        15 * 60_000,
      );
      if (!rl.allowed) {
        return reply.code(429).send({
          error: 'RATE_LIMITED',
          message: 'Too many login attempts. Please wait a few minutes and try again.',
        });
      }

      const member = await authRepo.findMemberByEmail(input.email);
      if (!member || !member.passwordHash) {
        await verifyDummyPasswordAsync(input.password);
        return reply.code(401).send({
          error: 'INVALID_CREDENTIALS',
          message: 'Incorrect email or password. Please check your credentials and try again.',
        });
      }

      if (member.lockedUntil && new Date(member.lockedUntil).getTime() > Date.now()) {
        await verifyDummyPasswordAsync(input.password);
        return reply.code(401).send({
          error: 'INVALID_CREDENTIALS',
          message: 'Incorrect email or password, or your account is temporarily locked.',
        });
      }

      const { valid, needsRehash } = await verifyPasswordAsync(input.password, member.passwordHash);
      if (!valid) {
        await pool.query(`SELECT auth_record_failed_login($1)`, [member.id]);
        return reply.code(401).send({
          error: 'INVALID_CREDENTIALS',
          message: 'Incorrect email or password. Please check your credentials and try again.',
        });
      }
      if (member.status !== 'active') {
        return reply.code(403).send({
          error: 'ACCOUNT_DISABLED',
          message: 'Your account has been disabled. Please contact your workspace administrator.',
        });
      }

      await pool.query(`SELECT auth_reset_login_attempts($1)`, [member.id]);

      if (needsRehash) {
        const upgradedHash = await hashPasswordAsync(input.password);
        await authRepo.updatePasswordHash(member.id, upgradedHash);
      }

      const { rawToken, sessionId } = await createServerSession(pool, {
        userId: member.userId,
        membershipId: member.id,
        tenantId: member.tenantId,
      });

      setSessionCookies(reply, rawToken, sessionId, jwtSecret, nodeEnv);

      return reply.code(200).send({
        emailVerified: Boolean(member.emailVerifiedAt),
        user: {
          id: member.userId,
          email: member.email,
          fullName: member.fullName,
          emailVerified: Boolean(member.emailVerifiedAt),
          role: member.role,
        },
        tenantId: member.tenantId,
      });
    },
  );

  app.post('/v1/auth/verify-email', async (request, reply) => {
    if (!verifyRequestOrigin(request, webOrigin)) {
      return reply.code(403).send({ error: 'CSRF_ORIGIN_MISMATCH' });
    }
    const body = parseJsonBody(request.body, z.object({ token: z.string().min(10).max(256) }));
    const tokenHash = createHash('sha256').update(body.token, 'utf8').digest();
    const res = await pool.query<{ auth_consume_email_verification: string | null }>(
      `SELECT auth_consume_email_verification($1)`,
      [tokenHash],
    );
    if (!res.rows[0]?.auth_consume_email_verification) {
      return reply.code(400).send({ error: 'INVALID_OR_EXPIRED_TOKEN' });
    }
    return reply.code(200).send({ ok: true });
  });

  app.post('/v1/auth/resend-verification', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.session!;
    const rl = await consumePostgresRateLimit(pool, `resend_verify:${session.membershipId}`, 5, 15 * 60_000);
    if (!rl.allowed) {
      return reply.code(429).send({ error: 'RATE_LIMITED' });
    }
    const verifyToken = randomBytes(32).toString('base64url');
    const verifyHash = createHash('sha256').update(verifyToken, 'utf8').digest();
    await pool.query(
      `SELECT auth_create_email_verification($1, $2, $3, $4)`,
      [session.tenantId, session.membershipId, verifyHash, new Date(Date.now() + 24 * 3600_000)],
    );
    try {
      await emailProvider.send({
        to: session.email,
        subject: 'Verify your LedgerMatch email',
        text: `Verify your email with token: ${verifyToken}`,
        token: verifyToken,
      });
    } catch (mailErr) {
      request.log.warn({ err: mailErr }, 'resend_verification_email_failed');
      return reply.code(422).send({ error: 'EMAIL_DELIVERY_FAILED' });
    }
    return reply.code(200).send({ ok: true });
  });

  app.post(
    '/v1/auth/totp/enroll',
    { preHandler: [requireAuth, requireRole(['owner', 'admin'])] },
    async (request, reply) => {
      const session = request.session!;
      const secret = generateTotpSecret();
      const otpauthUri = buildOtpAuthUri(secret, session.email);
      const encrypted = encryptSecret(secret, encryptionKeyBase64, encryptionKeyVersion);

      const recoveryCodes = Array.from({ length: 8 }, () => randomBytes(5).toString('hex'));
      const recoveryHashes = recoveryCodes.map((c) => createHash('sha256').update(c, 'utf8').digest());

      await pool.query(`SELECT auth_set_totp_secret($1, $2, $3)`, [
        session.membershipId,
        encrypted.ciphertext,
        encrypted.keyVersion,
      ]);
      await pool.query(`SELECT auth_store_recovery_codes($1, $2, $3)`, [
        session.tenantId,
        session.membershipId,
        recoveryHashes,
      ]);

      return reply.code(200).send({ secret, otpauthUri, recoveryCodes });
    },
  );

  app.post('/v1/auth/totp/verify', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.session!;
    const body = parseJsonBody(request.body, z.object({ code: z.string().min(6).max(20) }));
    const res = await pool.query<{ totp_secret_ciphertext: Buffer | null; totp_secret_key_version: string | null }>(
      `SELECT totp_secret_ciphertext, totp_secret_key_version FROM auth_get_totp_secret($1)`,
      [session.membershipId],
    );
    const cipher = res.rows[0]?.totp_secret_ciphertext;
    if (!cipher) {
      return reply.code(400).send({ error: 'TOTP_NOT_ENROLLED' });
    }
    const secret = decryptSecret(
      { ciphertext: cipher, keyVersion: res.rows[0]?.totp_secret_key_version ?? encryptionKeyVersion },
      encryptionKeyBase64,
    );
    if (!verifyTotpCode(secret, body.code)) {
      return reply.code(400).send({ error: 'INVALID_TOTP_CODE' });
    }
    return reply.code(200).send({ ok: true });
  });

  app.post('/v1/auth/forgot-password', async (request, reply) => {
    if (!verifyRequestOrigin(request, webOrigin)) {
      return reply.code(403).send({ error: 'CSRF_ORIGIN_MISMATCH' });
    }
    const body = parseJsonBody(request.body, z.object({ email: z.string().trim().email().max(254) }));
    const member = await authRepo.findMemberByEmail(body.email);
    if (member && member.status === 'active') {
      const resetToken = randomBytes(32).toString('base64url');
      const resetHash = createHash('sha256').update(resetToken, 'utf8').digest();
      await pool.query(
        `SELECT auth_create_password_reset($1, $2, $3, $4)`,
        [member.tenantId, member.id, resetHash, new Date(Date.now() + 3600_000)],
      );
      try {
        await emailProvider.send({
          to: member.email,
          subject: 'Reset your LedgerMatch password',
          text: `Reset your password with token: ${resetToken}`,
          token: resetToken,
        });
      } catch (mailErr) {
        request.log.warn({ err: mailErr }, 'forgot_password_email_failed');
      }
    }
    return reply.code(200).send({ ok: true });
  });

  app.post('/v1/auth/reset-password', async (request, reply) => {
    if (!verifyRequestOrigin(request, webOrigin)) {
      return reply.code(403).send({ error: 'CSRF_ORIGIN_MISMATCH' });
    }
    const body = parseJsonBody(
      request.body,
      z.object({ token: z.string().min(10).max(256), newPassword: z.string().min(8).max(128) }),
    );
    const tokenHash = createHash('sha256').update(body.token, 'utf8').digest();
    const newHash = await hashPasswordAsync(body.newPassword);
    const res = await pool.query<{ auth_consume_password_reset: string | null }>(
      `SELECT auth_consume_password_reset($1, $2)`,
      [tokenHash, newHash],
    );
    if (!res.rows[0]?.auth_consume_password_reset) {
      return reply.code(400).send({ error: 'INVALID_OR_EXPIRED_TOKEN' });
    }
    return reply.code(200).send({ ok: true });
  });

  app.post('/v1/auth/logout', { preHandler: [requireAuth] }, async (request, reply) => {
    const rawToken =
      request.cookies['__Host-lm_session'] ?? request.cookies['lm_session'];
    if (rawToken && !rawToken.includes('.')) {
      await revokeServerSession(pool, rawToken);
    }
    clearSessionCookies(reply, nodeEnv);
    return reply.code(200).send({ ok: true });
  });

  app.post('/v1/auth/logout-all', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.session!;
    await revokeAllUserSessions(pool, session.userId);
    clearSessionCookies(reply, nodeEnv);
    return reply.code(200).send({ ok: true });
  });

  app.get('/v1/auth/me', { preHandler: [requireAuth] }, async (request, reply) => {
    const session = request.session!;
    const ctx = await authRepo.getWorkspaceContext(session.tenantId, session.membershipId);
    return reply.code(200).send({
      user: {
        id: session.userId,
        email: session.email,
        role: session.role,
        emailVerified: Boolean(session.emailVerifiedAt),
        totpEnabled: Boolean(session.totpEnabled),
      },
      tenant: ctx.tenant,
      clients: ctx.clients,
    });
  });
}
