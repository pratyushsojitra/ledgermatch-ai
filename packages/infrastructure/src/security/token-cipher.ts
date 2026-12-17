import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export interface EncryptedPayload {
  readonly keyVersion: string;
  readonly ciphertext: Buffer; // [12-byte nonce][16-byte authTag][encrypted bytes]
}

/**
 * AES-256-GCM envelope encryption for QBO OAuth tokens.
 * Random 96-bit nonce per encryption; 128-bit auth tag.
 */
export function encryptSecret(
  plaintext: string,
  keyBase64: string,
  keyVersion: string,
): EncryptedPayload {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) {
    throw new Error('AES-256-GCM key must be exactly 32 bytes');
  }
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    keyVersion,
    ciphertext: Buffer.concat([nonce, authTag, encrypted]),
  };
}

export function decryptSecret(payload: EncryptedPayload, keyBase64: string): string {
  const key = Buffer.from(keyBase64, 'base64');
  if (key.length !== 32) {
    throw new Error('AES-256-GCM key must be exactly 32 bytes');
  }
  if (payload.ciphertext.length < 28) {
    throw new Error('Invalid ciphertext payload');
  }
  const nonce = payload.ciphertext.subarray(0, 12);
  const authTag = payload.ciphertext.subarray(12, 28);
  const encrypted = payload.ciphertext.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}
