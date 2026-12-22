import type { ExtractedInvoiceDto } from '@ledgermatch/application';

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /system\s+prompt/i,
  /override\s+(total|amount|po)/i,
  /you\s+must\s+approve/i,
  /<\/?system>/i,
];

function normalizeForSearch(text: string): string {
  return text.toLowerCase().replace(/[\s,]+/g, '');
}

function formatMinorVariants(minor: number, minorExponent = 2): string[] {
  const abs = Math.abs(minor);
  if (minorExponent === 0) {
    return [`${abs}`, `$${abs}`];
  }
  const factor = 10 ** minorExponent;
  const whole = Math.floor(abs / factor);
  const frac = String(abs % factor).padStart(minorExponent, '0');
  return [`${whole}.${frac}`, `${whole},${frac}`, `$${whole}`, `${abs}`];
}

export interface GroundingResult {
  grounded: boolean;
  ungroundedFields: string[];
  injectionDetected: boolean;
}

/**
 * Deterministic grounding check: verifies extracted invoice number, PO references,
 * and total amount actually appear in the untrusted source text, and flags prompt-injection attempts.
 */
export function verifyExtractionGrounding(
  dto: ExtractedInvoiceDto,
  sourceText: string,
  minorExponent = 2,
): GroundingResult {
  const injectionDetected = INJECTION_PATTERNS.some((re) => re.test(sourceText));
  const normSource = normalizeForSearch(sourceText);
  const ungroundedFields: string[] = [];

  if (dto.invoiceNumber) {
    const normInv = normalizeForSearch(dto.invoiceNumber);
    if (normInv.length > 0 && !normSource.includes(normInv)) {
      ungroundedFields.push('invoiceNumber');
    }
  }

  for (const po of dto.poReferences) {
    const normPo = normalizeForSearch(po);
    if (normPo.length > 0 && !normSource.includes(normPo)) {
      ungroundedFields.push(`poReference:${po}`);
    }
  }

  if (dto.totalMinor !== null && dto.totalMinor !== 0) {
    const variants = formatMinorVariants(dto.totalMinor, minorExponent);
    const found = variants.some((v) => normSource.includes(v));
    if (!found) {
      ungroundedFields.push('totalMinor');
    }
  }

  return {
    grounded: ungroundedFields.length === 0,
    ungroundedFields,
    injectionDetected,
  };
}
