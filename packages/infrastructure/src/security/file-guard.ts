import { createHash } from 'node:crypto';

export const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024; // 15MB hard MVP cap

export type DetectedFileType = 'pdf' | 'zip' | 'unknown';

/**
 * Magic-byte inspection (never trust filename extension or Content-Type header alone).
 */
export function detectMagicFileType(buffer: Buffer): DetectedFileType {
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'pdf';
  }
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07) &&
    (buffer[3] === 0x04 || buffer[3] === 0x06 || buffer[3] === 0x08)
  ) {
    return 'zip';
  }
  return 'unknown';
}

export function validateUploadBuffer(buffer: Buffer): {
  ok: boolean;
  fileType: DetectedFileType;
  sha256Hex: string;
  reason?: string;
} {
  const sha256Hex = createHash('sha256').update(buffer).digest('hex');
  if (buffer.length === 0) {
    return { ok: false, fileType: 'unknown', sha256Hex, reason: 'EMPTY_FILE' };
  }
  if (buffer.length > MAX_DOCUMENT_BYTES) {
    return { ok: false, fileType: 'unknown', sha256Hex, reason: 'FILE_TOO_LARGE_MAX_15MB' };
  }
  const fileType = detectMagicFileType(buffer);
  if (fileType === 'unknown') {
    return { ok: false, fileType, sha256Hex, reason: 'UNSUPPORTED_MAGIC_BYTES' };
  }
  return { ok: true, fileType, sha256Hex };
}
