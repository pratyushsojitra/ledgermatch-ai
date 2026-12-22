import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { parseDecimalToMinorUnits, validateCsvRows } from '@ledgermatch/application';
import { hashPassword, hashPasswordAsync, verifyPasswordAsync } from './auth/password.js';
import { signSessionToken } from './auth/session.js';
import { makeRequireAuth, requireRole } from './plugins/auth-guard.js';

describe('Phase 5: Argon2id, CSRF Origin, RBAC role matrix, and safe CSV money parser', () => {
  it('hashes with Argon2id and flags legacy scrypt hashes for rehash on login', async () => {
    const argonHash = await hashPasswordAsync('StrongPass123!');
    expect(argonHash.startsWith('$argon2id$')).toBe(true);
    const res1 = await verifyPasswordAsync('StrongPass123!', argonHash);
    expect(res1).toEqual({ valid: true, needsRehash: false });

    const legacyScrypt = hashPassword('LegacyPass123!');
    const res2 = await verifyPasswordAsync('LegacyPass123!', legacyScrypt);
    expect(res2).toEqual({ valid: true, needsRehash: true });
  });

  it('rejects state-changing requests with mismatched Origin header (CSRF)', async () => {
    const secret = 'a'.repeat(32);
    const tok = signSessionToken(
      {
        userId: 'u-1',
        membershipId: 'm-1',
        tenantId: 't-1',
        email: 'a@b.com',
        role: 'owner',
        exp: Date.now() + 60_000,
      },
      secret,
    );
    const guard = makeRequireAuth(secret, { webOrigin: 'https://app.ledgermatch.com' });
    const reply = {
      code: vi.fn().mockReturnThis(),
      send: vi.fn(),
    };
    await guard(
      {
        method: 'POST',
        headers: { origin: 'https://evil.example.com' },
        cookies: { lm_session: tok },
      } as never,
      reply as never,
    );
    expect(reply.code).toHaveBeenCalledWith(403);
    expect(reply.send).toHaveBeenCalledWith({ error: 'CSRF_ORIGIN_MISMATCH' });
  });

  it('enforces role permission matrix', async () => {
    const adminOnly = requireRole(['owner', 'admin']);
    const reply = { code: vi.fn().mockReturnThis(), send: vi.fn() };
    await adminOnly({ session: { role: 'read_only' } } as never, reply as never);
    expect(reply.code).toHaveBeenCalledWith(403);
  });

  it('parses CSV money with BigInt currency exponents and returns per-row validation errors', () => {
    expect(parseDecimalToMinorUnits('$1,234.56', 2)).toBe(123456n);
    expect(parseDecimalToMinorUnits('1000', 0)).toBe(1000n);
    expect(parseDecimalToMinorUnits('1.234', 3)).toBe(1234n);
    expect(() => parseDecimalToMinorUnits('1.234', 2)).toThrow();

    const rowSchema = z.object({ po: z.string().min(1), qty: z.string().regex(/^\d+$/) });
    const res = validateCsvRows(
      [
        { po: 'PO-1', qty: '10' },
        { po: '', qty: 'abc' },
      ],
      rowSchema,
    );
    expect(res.validRows).toHaveLength(1);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]?.row).toBe(3);
  });
});
