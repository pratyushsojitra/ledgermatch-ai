import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import argon2 from 'argon2';

export async function hashPasswordAsync(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
}

export async function verifyPasswordAsync(
  password: string,
  stored: string,
): Promise<{ valid: boolean; needsRehash: boolean }> {
  if (stored.startsWith('$argon2')) {
    const valid = await argon2.verify(stored, password);
    return { valid, needsRehash: false };
  }
  // Legacy scrypt format: saltHex:hashHex -> verify and flag for transparent Argon2id migration
  const valid = verifyPassword(password, stored);
  return { valid, needsRehash: valid };
}

// Precomputed Argon2id hash of a random string to equalize timing when user does not exist.
const DUMMY_ARGON2_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

export async function verifyDummyPasswordAsync(password: string): Promise<void> {
  await argon2.verify(DUMMY_ARGON2_HASH, password).catch(() => false);
}

/** @deprecated Legacy sync scrypt kept only for test fixtures; never use in request handlers. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const actual = scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}
