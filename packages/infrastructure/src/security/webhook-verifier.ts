import { createHmac, timingSafeEqual } from 'node:crypto';

function safeCompareBase64(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Verifies Intuit QuickBooks Online `intuit-signature` (Base64 HMAC-SHA256 over raw body).
 */
export function verifyQboWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  verifierToken: string,
): boolean {
  if (!signatureHeader || !verifierToken) return false;
  const expected = createHmac('sha256', verifierToken).update(rawBody).digest('base64');
  return safeCompareBase64(expected, signatureHeader.trim());
}

/**
 * Verifies Standard Webhooks (Dodo Payments) signature over `webhook-id.webhook-timestamp.rawBody`.
 */
export function verifyStandardWebhookSignature(
  rawBody: Buffer,
  headers: {
    webhookId?: string;
    webhookTimestamp?: string;
    webhookSignature?: string;
  },
  secret: string,
  maxSkewSeconds = 300,
): boolean {
  const { webhookId, webhookTimestamp, webhookSignature } = headers;
  if (!webhookId || !webhookTimestamp || !webhookSignature || !secret) return false;

  const ts = Number(webhookTimestamp);
  if (!Number.isFinite(ts)) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - ts) > maxSkewSeconds) return false;

  const rawSecret = secret.startsWith('whsec_')
    ? Buffer.from(secret.slice(6), 'base64')
    : Buffer.from(secret, 'utf8');
  const signedPayload = `${webhookId}.${webhookTimestamp}.${rawBody.toString('utf8')}`;
  const expected = createHmac('sha256', rawSecret).update(signedPayload).digest('base64');

  const candidates = webhookSignature.split(' ').map((part) => {
    const [, sig] = part.split(',');
    return sig ?? '';
  });
  return candidates.some((sig) => sig.length > 0 && safeCompareBase64(expected, sig));
}
