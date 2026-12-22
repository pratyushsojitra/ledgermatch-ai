import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createIntegrationDb, type IntegrationContext } from './harness.js';
import { buildApiApp } from '../../apps/api/src/app.js';
import { generateTotpCode } from '../../apps/api/src/auth/totp.js';

let ctx: IntegrationContext;

describe('Item 6: Email verification, lockout + rate_limit_buckets, TOTP step-up, and password reset (real Postgres)', () => {
  beforeAll(async () => {
    ctx = await createIntegrationDb();
  }, 30_000);

  afterAll(async () => {
    await ctx?.teardown();
  });

  it('enforces email verification before upload, locks out after 5 failed logins, enforces TOTP step-up, and revokes sessions on password reset', async () => {
    const sentEmails: Array<{ to: string; subject: string; token?: string }> = [];
    const app = await buildApiApp({
      pool: ctx.asApp(),
      jwtSecret: 'test_jwt_secret_key_at_least_32_characters_long',
      webOrigin: 'http://localhost:3000',
      nodeEnv: 'test',
      encryptionKeyBase64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
      emailProvider: {
        send: async (msg) => {
          sentEmails.push({ to: msg.to, subject: msg.subject, ...(msg.token ? { token: msg.token } : {}) });
        },
      },
    });

    // 1. Signup sends email verification token; unverified user is blocked from upload (403 EMAIL_NOT_VERIFIED)
    const signupRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/signup',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({
        fullName: 'Sec Owner',
        firmName: 'Sec Firm',
        email: 'sec-owner@example.com',
        password: 'InitialPassword123!',
      }),
    });
    expect(signupRes.statusCode).toBe(201);
    const { defaultClient } = signupRes.json() as { defaultClient: { id: string } };
    const sessCookie = signupRes.cookies.find((c) => c.name === 'lm_session')!.value;
    const csrfCookie = signupRes.cookies.find((c) => c.name === 'lm_csrf')!.value;

    const verifyEmailMsg = sentEmails.find((e) => e.to === 'sec-owner@example.com' && e.token);
    expect(verifyEmailMsg?.token).toBeDefined();

    const boundary = '----FormBoundarySec';
    const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n');
    const multipartBody = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="test.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
      pdfBytes,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);

    const blockedUpload = await app.inject({
      method: 'POST',
      url: `/v1/invoices/upload-pdf?clientId=${defaultClient.id}`,
      cookies: { lm_session: sessCookie, lm_csrf: csrfCookie },
      headers: {
        origin: 'http://localhost:3000',
        'x-csrf-token': csrfCookie,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: multipartBody,
    });
    expect(blockedUpload.statusCode).toBe(403);
    expect(blockedUpload.json().error).toBe('EMAIL_NOT_VERIFIED');

    // Verify email -> upload succeeds (202)
    const verifyRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/verify-email',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ token: verifyEmailMsg!.token }),
    });
    expect(verifyRes.statusCode).toBe(200);

    const allowedUpload = await app.inject({
      method: 'POST',
      url: `/v1/invoices/upload-pdf?clientId=${defaultClient.id}`,
      cookies: { lm_session: sessCookie, lm_csrf: csrfCookie },
      headers: {
        origin: 'http://localhost:3000',
        'x-csrf-token': csrfCookie,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: multipartBody,
    });
    expect(allowedUpload.statusCode).toBe(202);

    // 2. TOTP enrollment & step-up enforcement on billing checkout
    const enrollRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/totp/enroll',
      cookies: { lm_session: sessCookie, lm_csrf: csrfCookie },
      headers: { origin: 'http://localhost:3000', 'x-csrf-token': csrfCookie, 'content-type': 'application/json' },
      payload: JSON.stringify({}),
    });
    expect(enrollRes.statusCode).toBe(200);
    const { secret, otpauthUri, recoveryCodes } = enrollRes.json() as {
      secret: string;
      otpauthUri: string;
      recoveryCodes: string[];
    };
    expect(otpauthUri).toContain('otpauth://totp/');
    expect(recoveryCodes.length).toBeGreaterThanOrEqual(8);

    const code = generateTotpCode(secret);
    const totpVerifyRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/totp/verify',
      cookies: { lm_session: sessCookie, lm_csrf: csrfCookie },
      headers: { origin: 'http://localhost:3000', 'x-csrf-token': csrfCookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ code }),
    });
    expect(totpVerifyRes.statusCode).toBe(200);

    // Billing checkout without x-totp-code -> 403 TOTP_STEP_UP_REQUIRED
    const noTotpCheckout = await app.inject({
      method: 'POST',
      url: '/v1/billing/checkout',
      cookies: { lm_session: sessCookie, lm_csrf: csrfCookie },
      headers: { origin: 'http://localhost:3000', 'x-csrf-token': csrfCookie, 'content-type': 'application/json' },
      payload: JSON.stringify({ planCode: 'pro' }),
    });
    expect(noTotpCheckout.statusCode).toBe(403);
    expect(noTotpCheckout.json().error).toBe('TOTP_STEP_UP_REQUIRED');

    // 3. Lockout after 5 failed logins + rate_limit_buckets populated
    for (let i = 0; i < 5; i += 1) {
      const bad = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
        payload: JSON.stringify({ email: 'sec-owner@example.com', password: 'WrongPassword!' }),
      });
      expect(bad.statusCode).toBe(401);
    }
    const lockedAttempt = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'sec-owner@example.com', password: 'InitialPassword123!' }),
    });
    expect(lockedAttempt.statusCode).toBe(401);
    expect(lockedAttempt.json().error).toBe('INVALID_CREDENTIALS');

    const bucketRow = await ctx.adminPool.query(`SELECT count(*)::int AS cnt FROM rate_limit_buckets`);
    expect(bucketRow.rows[0]?.cnt).toBeGreaterThan(0);

    // 4. Password reset flow revokes all sessions and clears lockout
    const forgotRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/forgot-password',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'sec-owner@example.com' }),
    });
    expect(forgotRes.statusCode).toBe(200);
    const resetMsg = sentEmails.filter((e) => e.to === 'sec-owner@example.com' && e.token).at(-1);
    expect(resetMsg?.token).toBeDefined();

    const resetRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/reset-password',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ token: resetMsg!.token, newPassword: 'NewStrongPassword456!' }),
    });
    expect(resetRes.statusCode).toBe(200);

    // Old session must now be revoked (401)
    const oldSessAfterReset = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      cookies: { lm_session: sessCookie },
    });
    expect(oldSessAfterReset.statusCode).toBe(401);

    // New password works
    const newLogin = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      payload: JSON.stringify({ email: 'sec-owner@example.com', password: 'NewStrongPassword456!' }),
    });
    expect(newLogin.statusCode).toBe(200);

    await app.close();
  }, 30_000);
});
