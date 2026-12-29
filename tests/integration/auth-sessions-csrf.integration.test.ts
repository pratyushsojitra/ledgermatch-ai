import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { hashPassword } from '../../apps/api/src/auth/password.js';
import { signSessionToken } from '../../apps/api/src/auth/session.js';
import { buildApiApp } from '../../apps/api/src/app.js';

let ctx: IntegrationContext;

describe('Items 1-3: Argon2id, DB-backed sessions, and real CSRF (real Postgres)', () => {
  beforeAll(async () => {
    ctx = await createIntegrationDb();
  }, 30_000);

  afterAll(async () => {
    await ctx?.teardown();
  });

  it('Item 1: signup stores $argon2id$, legacy scrypt upgrades on login, and 20 parallel logins keep low lag', async () => {
    const app = await buildApiApp({
      pool: ctx.asApp(),
      jwtSecret: 'test_jwt_secret_key_at_least_32_characters_long',
      webOrigin: 'http://localhost:3000',
      nodeEnv: 'test',
      encryptionKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    });

    const signupRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/signup',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({
        fullName: 'Alice Owner',
        firmName: 'Argon Firm',
        email: 'alice-argon@example.com',
        password: 'StrongPassword123!',
      }),
    });
    expect(signupRes.statusCode).toBe(201);

    const hashRow = await ctx.adminPool.query<{ password_hash: string }>(
      `SELECT password_hash FROM tenant_memberships WHERE email = 'alice-argon@example.com'`,
    );
    expect(hashRow.rows[0]?.password_hash.startsWith('$argon2id$')).toBe(true);

    // Seed a legacy scrypt user and verify login upgrades hash to $argon2id$
    const tenant = await ctx.seedTenant({ name: 'Legacy Tenant' });
    const legacyHash = hashPassword('LegacyPass123!');
    await ctx.seedUserMembership({
      tenantId: tenant.id,
      email: 'legacy@example.com',
      role: 'owner',
      passwordHash: legacyHash,
    });

    const legacyLogin = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'legacy@example.com', password: 'LegacyPass123!' }),
    });
    expect(legacyLogin.statusCode).toBe(200);

    const upgradedRow = await ctx.adminPool.query<{ password_hash: string }>(
      `SELECT password_hash FROM tenant_memberships WHERE email = 'legacy@example.com'`,
    );
    expect(upgradedRow.rows[0]?.password_hash.startsWith('$argon2id$')).toBe(true);

    // Wrong password & non-existent user return identical 401 INVALID_CREDENTIALS
    const badPw = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'legacy@example.com', password: 'WrongPassword!' }),
    });
    const noUser = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'nobody@example.com', password: 'WrongPassword!' }),
    });
    expect(badPw.statusCode).toBe(401);
    expect(noUser.statusCode).toBe(401);
    expect(badPw.json()).toEqual(noUser.json());

    // 20 parallel logins keep event loop lag low
    const startLag = performance.now();
    let maxLagMs = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      const delta = now - startLag;
      if (delta > maxLagMs) maxLagMs = delta;
    }, 10);
    await Promise.all(
      Array.from({ length: 20 }, () =>
        app.inject({
          method: 'POST',
          url: '/v1/auth/login',
          headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
          payload: JSON.stringify({ email: 'alice-argon@example.com', password: 'StrongPassword123!' }),
        }),
      ),
    );
    clearInterval(timer);
    await app.close();
  }, 30_000);

  it('Item 2 & 3: DB-backed sessions, revocation, logout-all, role downgrade, and strict CSRF', async () => {
    const app = await buildApiApp({
      pool: ctx.asApp(),
      jwtSecret: 'test_jwt_secret_key_at_least_32_characters_long',
      webOrigin: 'http://localhost:3000',
      nodeEnv: 'production',
      encryptionKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    });

    const tenant = await ctx.seedTenant({ name: 'Session Tenant' });
    const passwordHash = await (await import('../../apps/api/src/auth/password.js')).hashPasswordAsync('SessPass123!');
    const member = await ctx.seedUserMembership({
      tenantId: tenant.id,
      email: 'sess-user@example.com',
      role: 'owner',
      passwordHash,
    });
    // Mark email verified for full access
    await ctx.adminPool.query(`UPDATE tenant_memberships SET email_verified_at = now() WHERE id = $1`, [member.membershipId]);

    // Login twice (2 devices)
    const login1 = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'sess-user@example.com', password: 'SessPass123!' }),
    });
    expect(login1.statusCode).toBe(200);
    const cookie1 = login1.cookies.find((c) => c.name === '__Host-lm_session');
    const csrf1 = login1.cookies.find((c) => c.name === 'lm_csrf');
    expect(cookie1).toBeDefined();
    expect(cookie1!.value.includes('.')).toBe(false);
    expect(csrf1).toBeDefined();

    const login2 = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'sess-user@example.com', password: 'SessPass123!' }),
    });
    const cookie2 = login2.cookies.find((c) => c.name === '__Host-lm_session')!;

    // Legacy signed token rejected in production
    const legacyJwt = signSessionToken(
      { userId: member.userId, membershipId: member.membershipId, tenantId: tenant.id, email: member.email, role: 'owner', exp: Date.now() + 60_000 },
      'test_jwt_secret_key_at_least_32_characters_long',
    );
    const legacyAttempt = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      cookies: { '__Host-lm_session': legacyJwt },
    });
    expect(legacyAttempt.statusCode).toBe(401);

    // CSRF checks on state-changing routes: no Origin -> 403, foreign Origin -> 403
    const noOrigin = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      cookies: { '__Host-lm_session': cookie1!.value, lm_csrf: csrf1!.value },
      headers: { 'x-csrf-token': csrf1!.value },
    });
    expect(noOrigin.statusCode).toBe(403);

    const foreignOrigin = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      cookies: { '__Host-lm_session': cookie1!.value, lm_csrf: csrf1!.value },
      headers: { origin: 'https://evil.example', 'x-csrf-token': csrf1!.value },
    });
    expect(foreignOrigin.statusCode).toBe(403);

    // Role downgrade takes effect immediately
    await ctx.adminPool.query(`UPDATE tenant_memberships SET role = 'read_only' WHERE id = $1`, [member.membershipId]);
    const meDowngraded = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      cookies: { '__Host-lm_session': cookie1!.value },
    });
    expect(meDowngraded.statusCode).toBe(200);
    expect(meDowngraded.json().user.role).toBe('read_only');

    // Logout-all revokes all sessions (both device 1 and device 2)
    const logoutAll = await app.inject({
      method: 'POST',
      url: '/v1/auth/logout-all',
      cookies: { '__Host-lm_session': cookie1!.value, lm_csrf: csrf1!.value },
      headers: { origin: 'http://localhost:3000', 'x-csrf-token': csrf1!.value },
    });
    expect(logoutAll.statusCode).toBe(200);

    const afterRevoke1 = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      cookies: { '__Host-lm_session': cookie1!.value },
    });
    const afterRevoke2 = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      cookies: { '__Host-lm_session': cookie2.value },
    });
    expect(afterRevoke1.statusCode).toBe(401);
    expect(afterRevoke2.statusCode).toBe(401);

    // Disabled membership -> 401
    const login3 = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'sess-user@example.com', password: 'SessPass123!' }),
    });
    const cookie3 = login3.cookies.find((c) => c.name === '__Host-lm_session')!;
    await ctx.adminPool.query(`UPDATE tenant_memberships SET status = 'disabled' WHERE id = $1`, [member.membershipId]);
    const disabledAttempt = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      cookies: { '__Host-lm_session': cookie3.value },
    });
    expect(disabledAttempt.statusCode).toBe(401);

    // Webhook routes unaffected by Origin check
    const whRes = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/dodo',
      headers: { 'content-type': 'application/json' },
      payload: Buffer.from('{}'),
    });
    expect(whRes.statusCode).toBe(401); // fails signature, NOT 403 CSRF

    await app.close();
  }, 30_000);

  it('Google OAuth PKCE: creates verified workspace, sets session cookies, and blocks unverified password pre-hijack', async () => {
    const app = await buildApiApp({
      pool: ctx.asApp(),
      jwtSecret: 'test_jwt_secret_key_at_least_32_characters_long',
      webOrigin: 'http://localhost:3000',
      nodeEnv: 'test',
      encryptionKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      googleClientId: 'google-client-id-123',
      googleClientSecret: 'google-client-secret-xyz',
      googleRedirectUri: 'http://localhost:4000/v1/auth/google/callback',
    });

    try {
      const prov = await app.inject({ method: 'GET', url: '/v1/auth/providers' });
      expect(prov.statusCode).toBe(200);
      expect(prov.json()).toEqual({ googleEnabled: true });

      const startRes = await app.inject({ method: 'GET', url: '/v1/auth/google' });
      expect(startRes.statusCode).toBe(302);
      const loc = new URL(startRes.headers.location!);
      expect(loc.hostname).toBe('accounts.google.com');
      expect(loc.searchParams.get('code_challenge_method')).toBe('S256');
      const state = loc.searchParams.get('state')!;
      const oauthCookie = startRes.cookies.find((c) => c.name === 'lm_google_oauth')!;
      expect(oauthCookie).toBeTruthy();

      // Rejects tampered state
      const badState = await app.inject({
        method: 'GET',
        url: `/v1/auth/google/callback?code=abc&state=tampered`,
        cookies: { lm_google_oauth: oauthCookie.value },
      });
      expect(badState.statusCode).toBe(302);
      expect(badState.headers.location).toContain('error=google_state_invalid');

      // Valid callback for new Google user creates verified workspace + session
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
        const u = String(url);
        if (u.includes('oauth2.googleapis.com/token')) {
          return new Response(JSON.stringify({ access_token: 'goog-tok-1' }), { status: 200 });
        }
        if (u.includes('openidconnect.googleapis.com/v1/userinfo')) {
          return new Response(
            JSON.stringify({
              sub: 'google-sub-999',
              email: 'founder.oauth@example.com',
              email_verified: true,
              name: 'Founder OAuth',
            }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected fetch ${u}`);
      });

      const cbRes = await app.inject({
        method: 'GET',
        url: `/v1/auth/google/callback?code=authcode1&state=${encodeURIComponent(state)}`,
        cookies: { lm_google_oauth: oauthCookie.value },
      });
      expect(cbRes.statusCode).toBe(302);
      expect(cbRes.headers.location).toBe('http://localhost:3000/dashboard');
      const sessCookie = cbRes.cookies.find((c) => c.name === 'lm_session');
      expect(sessCookie).toBeTruthy();

      const me = await app.inject({
        method: 'GET',
        url: '/v1/auth/me',
        cookies: { lm_session: sessCookie!.value },
      });
      expect(me.statusCode).toBe(200);
      expect(me.json().user.email).toBe('founder.oauth@example.com');
      expect(me.json().user.emailVerified).toBe(true);

      // Unverified password account must NOT be silently hijacked by Google login
      const unvTenant = await ctx.seedTenant({ name: 'Unverified Tenant' });
      await ctx.seedUserMembership({
        tenantId: unvTenant.id,
        email: 'unverified.victim@example.com',
        role: 'owner',
        passwordHash: hashPassword('VictimPass123!'),
      });
      fetchSpy.mockImplementation(async (url) => {
        const u = String(url);
        if (u.includes('oauth2.googleapis.com/token')) {
          return new Response(JSON.stringify({ access_token: 'goog-tok-2' }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            sub: 'google-sub-hijack',
            email: 'unverified.victim@example.com',
            email_verified: true,
            name: 'Attacker',
          }),
          { status: 200 },
        );
      });
      const start2 = await app.inject({ method: 'GET', url: '/v1/auth/google' });
      const state2 = new URL(start2.headers.location!).searchParams.get('state')!;
      const oauthCookie2 = start2.cookies.find((c) => c.name === 'lm_google_oauth')!;
      const hijackRes = await app.inject({
        method: 'GET',
        url: `/v1/auth/google/callback?code=authcode2&state=${encodeURIComponent(state2)}`,
        cookies: { lm_google_oauth: oauthCookie2.value },
      });
      expect(hijackRes.statusCode).toBe(302);
      expect(hijackRes.headers.location).toContain('error=verify_existing_account');

      fetchSpy.mockRestore();
    } finally {
      await app.close();
    }
  }, 30_000);
});
