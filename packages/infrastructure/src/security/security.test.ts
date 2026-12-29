import { createHmac, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDecimalToMinorUnits } from '@ledgermatch/application';
import {
  decryptSecret,
  encryptSecret,
  LocalArtifactStore,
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

describe('LocalArtifactStore path traversal protection', () => {
  it('blocks sibling-prefix directory traversal and NUL bytes', async () => {
    const base = join(tmpdir(), `lm-art-${Date.now()}`);
    const store = new LocalArtifactStore(base);
    await expect(store.getObject(`../${base.split(/[/\\]/).pop()}-evil/secret.pdf`)).rejects.toThrow(
      'INVALID_ARTIFACT_KEY',
    );
    await expect(store.getObject('../../etc/passwd')).rejects.toThrow('INVALID_ARTIFACT_KEY');
    await expect(store.putObject('tenant/a\0b.pdf', Buffer.from('%PDF-1.4'))).rejects.toThrow(
      'INVALID_ARTIFACT_KEY',
    );
  });
});

describe('parseDecimalToMinorUnits financial precision', () => {
  it('parses valid grouped/large values cleanly and rejects malformed comma groupings', () => {
    expect(parseDecimalToMinorUnits('$1,234.50', 2)).toBe(123450n);
    expect(parseDecimalToMinorUnits('999999999999999.99', 2)).toBe(99999999999999999n);
    expect(() => parseDecimalToMinorUnits('1,2.30', 2)).toThrow();
    expect(() => parseDecimalToMinorUnits('12,,34', 2)).toThrow();
    expect(() => parseDecimalToMinorUnits('1.005', 2)).toThrow();
  });
});
