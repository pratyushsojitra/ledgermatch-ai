import type { z } from 'zod';

/**
 * Pure string/BigInt decimal-to-minor-unit parser using currency exponent.
 * Never uses IEEE-754 Number() * 100.
 */
export function parseDecimalToMinorUnits(raw: string, exponent = 2): bigint {
  const trimmed = raw.trim().replace(/^([$€£¥₹])\s*/, '');
  const signMatch = /^([+-])?(.*)$/.exec(trimmed);
  const signPrefix = signMatch?.[1] ?? '';
  let numStr = (signMatch?.[2] ?? '').replace(/^([$€£¥₹])\s*/, '').replace(/\s+/g, '');

  if (numStr.includes(',')) {
    // Reject malformed comma groupings such as "1,2.3" or "12,,34"
    if (!/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(numStr)) {
      throw new Error(`Invalid money grouping: ${raw}`);
    }
    numStr = numStr.replace(/,/g, '');
  }

  const clean = `${signPrefix}${numStr}`;
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(clean);
  if (!match) {
    throw new Error(`Invalid money string: ${raw}`);
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const intPart = BigInt(match[2] ?? '0');
  const fracRaw = match[3] ?? '';
  if (fracRaw.length > exponent) {
    throw new Error(`Too many decimal places for exponent ${exponent}: ${raw}`);
  }
  const fracPadded = fracRaw.padEnd(exponent, '0');
  const scale = 10n ** BigInt(exponent);
  const fracPart = fracPadded ? BigInt(fracPadded) : 0n;
  const result = sign * (intPart * scale + fracPart);
  return result === 0n ? 0n : result;
}

/**
 * Lightweight RFC-4180 CSV parser (handles quoted fields and commas inside quotes).
 */
export function parseCsvRecords(csvText: string, maxRows = 1000): Array<Record<string, string>> {
  const lines = csvText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  if (lines.length - 1 > maxRows) {
    throw new Error(`CSV_MAX_ROWS_EXCEEDED:${maxRows}`);
  }

  const splitRow = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i]!;
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = splitRow(lines[0]!).map((h) => h.toLowerCase().trim());
  const records: Array<Record<string, string>> = [];

  for (let i = 1; i < lines.length; i += 1) {
    const cols = splitRow(lines[i]!);
    const rec: Record<string, string> = {};
    headers.forEach((h, idx) => {
      rec[h] = cols[idx] ?? '';
    });
    records.push(rec);
  }
  return records;
}

export function validateCsvRows<T>(
  records: ReadonlyArray<Record<string, string>>,
  schema: z.ZodSchema<T>,
): { validRows: T[]; errors: Array<{ row: number; error: string }> } {
  const validRows: T[] = [];
  const errors: Array<{ row: number; error: string }> = [];
  records.forEach((rec, idx) => {
    const parsed = schema.safeParse(rec);
    if (parsed.success) {
      validRows.push(parsed.data);
    } else {
      errors.push({
        row: idx + 2, // 1-indexed including header
        error: parsed.error.issues.map((e) => `${e.path.join('.')}: ${e.message}`).join('; '),
      });
    }
  });
  return { validRows, errors };
}
