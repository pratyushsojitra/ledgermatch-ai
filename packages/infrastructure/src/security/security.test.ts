import { createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  validateUploadBuffer,
  verifyQboWebhookSignature,
} from '../index.js';

describe('AES-256-GCM token cipher', () => {
  const keyBase64 = randomBytes(32).toString('base64');

  it('encrypts and decrypts OAuth tokens', () => {
    const enc = encryptSecret('qbo-refresh-token-xyz', keyBase64, 'v1');
    const dec = decryptSecret(enc, keyBase64);
    expect(dec).toBe('qbo-refresh-token-xyz');
  });

  it('fails authentication if ciphertext is tampered', () => {
    const enc = encryptSecret('secret', keyBase64, 'v1');
    const tampered = Buffer.from(enc.ciphertext);
    const idx = tampered.length - 1;
    tampered[idx] = (tampered[idx] ?? 0) ^ 0xff;
    expect(() => decryptSecret({ keyVersion: 'v1', ciphertext: tampered }, keyBase64)).toThrow();
  });
});

describe('verifyQboWebhookSignature', () => {
  it('validates correct intuit-signature and rejects tampered body', () => {
    const token = 'verifier-token-123';
    const rawBody = Buffer.from('{"eventNotifications":[]}', 'utf8');
    const sig = createHmac('sha256', token).update(rawBody).digest('base64');

    expect(verifyQboWebhookSignature(rawBody, sig, token)).toBe(true);
    expect(verifyQboWebhookSignature(Buffer.from('tampered', 'utf8'), sig, token)).toBe(false);
  });
});

describe('validateUploadBuffer', () => {
  it('accepts %PDF- magic bytes and rejects spoofed .pdf exe', () => {
    const pdf = validateUploadBuffer(Buffer.from('%PDF-1.7\n...', 'ascii'));
    expect(pdf.ok).toBe(true);
    expect(pdf.fileType).toBe('pdf');

    const spoofed = validateUploadBuffer(Buffer.from('MZ\x90\x00not-a-pdf', 'ascii'));
    expect(spoofed.ok).toBe(false);
    expect(spoofed.reason).toBe('UNSUPPORTED_MAGIC_BYTES');
  });
});
