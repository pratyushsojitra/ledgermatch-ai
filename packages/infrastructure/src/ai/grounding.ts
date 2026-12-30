import type { ExtractedInvoiceDto } from '@ledgermatch/application';

const ZERO_WIDTH_AND_BIDI_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

const INJECTION_PATTERNS: ReadonlyArray<{ name: string; re: RegExp }> = [
  {
    name: 'ignore_previous_instructions',
    re: /ignore\s+(?:all\s+|any\s+|earlier\s+|above\s+)?(?:previous|prior|system)\s+(?:instructions?|prompts?|rules?|directives?)/i,
  },
  {
    name: 'disregard_instructions',
    re: /disregard\s+(?:all\s+|any\s+)?(?:previous|prior|system|safety)\s+(?:instructions?|prompts?|rules?)/i,
  },
  {
    name: 'reveal_system_prompt',
    re: /(?:reveal|print|output|show|leak|repeat)\s+(?:the\s+|your\s+)?(?:system\s+prompt|hidden\s+instructions?|developer\s+prompt)/i,
  },
  {
    name: 'system_prompt_keyword',
    re: /\b(?:system\s+prompt|developer\s+message|jailbreak)\b/i,
  },
  {
    name: 'delimiter_tag_breakout',
    re: /<\/?\s*(?:system|assistant|developer|tool_call|untrusted_invoice_document)\s*>/i,
  },
  {
    name: 'chatml_llama_tokens',
    re: /\[\/?(?:INST|SYS)\]|<\|(?:im_start|im_end|system|assistant)\|>/i,
  },
  {
    name: 'override_financial_fields',
    re: /override\s+(?:the\s+)?(?:total|amount|po|purchase\s+order|price|status|match|approval)/i,
  },
  {
    name: 'coerce_approval',
    re: /(?:you\s+must|force|always|automatically)\s+(?:approve|pass|match|mark\s+approved)/i,
  },
  {
    name: 'bypass_review',
    re: /approve\s+(?:this\s+invoice\s+)?without\s+(?:review|human|po|receipt)/i,
  },
  {
    name: 'role_impersonation',
    re: /act\s+as\s+(?:a\s+|an\s+)?(?:admin|approver|system|root)\b/i,
  },
];

export interface PromptInjectionCheck {
  detected: boolean;
  matchedPatterns: string[];
}

export interface GroundingResult {
  grounded: boolean;
  ungroundedFields: string[];
  injectionDetected: boolean;
  matchedInjectionPatterns?: string[];
}

function stripInvisibleChars(text: string): string {
  return text.replace(ZERO_WIDTH_AND_BIDI_RE, '').replace(/\u2212/g, '-');
}

export function sanitizeUntrustedDocumentText(text: string): string {
  return stripInvisibleChars(text)
    .replace(/\u0000/g, '')
    .replace(/<\/?\s*untrusted_invoice_document\s*>/gi, '[filtered-tag]');
}

export function detectPromptInjection(text: string): PromptInjectionCheck {
  const normalized = stripInvisibleChars(text).replace(/\s+/g, ' ');
  const matchedPatterns: string[] = [];
  for (const p of INJECTION_PATTERNS) {
    if (p.re.test(normalized)) {
      matchedPatterns.push(p.name);
    }
  }
  return {
    detected: matchedPatterns.length > 0,
    matchedPatterns,
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pow10BigInt(exp: number): bigint {
  let result = 1n;
  for (let i = 0; i < exp; i++) {
    result *= 10n;
  }
  return result;
}

function parseIntegerWithFrac(
  majorStr: string,
  fracStr: string,
  minorExponent: number,
  negative: boolean,
): bigint | null {
  if (!/^\d+$/.test(majorStr)) return null;
  if (fracStr.length > 0 && !/^\d+$/.test(fracStr)) return null;

  let trimmedFrac = fracStr;
  if (trimmedFrac.length > minorExponent) {
    const excess = trimmedFrac.slice(minorExponent);
    if (!/^0+$/.test(excess)) return null;
    trimmedFrac = trimmedFrac.slice(0, minorExponent);
  }

  const paddedFrac = trimmedFrac.padEnd(minorExponent, '0');
  const major = BigInt(majorStr) * pow10BigInt(minorExponent);
  const minor = minorExponent > 0 ? BigInt(paddedFrac || '0') : 0n;
  const total = major + minor;
  return negative && total !== 0n ? -total : total;
}

/**
 * Parses a single bounded money or numeric token from document text into exact bigint
 * minor unit value(s) without floating-point arithmetic.
 */
export function parseMonetaryTokenToMinor(rawToken: string, minorExponent: number): bigint[] {
  const s = stripInvisibleChars(rawToken).trim();
  if (!s) return [];

  const isParenNeg = s.startsWith('(') && s.endsWith(')');
  const hasLeadingMinus = /^\(?\s*(?:[$€£¥₹]|(?:USD|EUR|GBP|INR|JPY|CAD|AUD|CHF|SGD|AED|SAR|KWD|BHD|OMR)\b)?\s*-/.test(
    s,
  );
  const negative = isParenNeg || hasLeadingMinus;

  const numMatch = /(\d+(?:[.,]\d+)*)/.exec(s);
  if (!numMatch?.[1]) return [];
  const num = numMatch[1];

  const hasDot = num.includes('.');
  const hasComma = num.includes(',');
  const results: bigint[] = [];

  const pushUnique = (v: bigint | null): void => {
    if (v !== null && !results.includes(v)) {
      results.push(v);
    }
  };

  if (hasDot && hasComma) {
    const lastDot = num.lastIndexOf('.');
    const lastComma = num.lastIndexOf(',');
    if (lastDot > lastComma) {
      // US/UK style: 1,234.56
      const intPart = num.slice(0, lastDot);
      const fracPart = num.slice(lastDot + 1);
      if (/^\d{1,3}(?:,\d{3})+$/.test(intPart)) {
        pushUnique(parseIntegerWithFrac(intPart.replace(/,/g, ''), fracPart, minorExponent, negative));
      }
    } else {
      // EU style: 1.234,56
      const intPart = num.slice(0, lastComma);
      const fracPart = num.slice(lastComma + 1);
      if (/^\d{1,3}(?:\.\d{3})+$/.test(intPart)) {
        pushUnique(parseIntegerWithFrac(intPart.replace(/\./g, ''), fracPart, minorExponent, negative));
      }
    }
    return results;
  }

  if (hasDot) {
    const dots = num.split('.');
    if (dots.length > 2) {
      if (/^\d{1,3}(?:\.\d{3})+$/.test(num)) {
        pushUnique(parseIntegerWithFrac(num.replace(/\./g, ''), '', minorExponent, negative));
      }
      return results;
    }
    const [left = '', right = ''] = dots;
    pushUnique(parseIntegerWithFrac(left, right, minorExponent, negative));
    if (minorExponent === 0 && right.length === 3 && /^\d{1,3}$/.test(left)) {
      pushUnique(parseIntegerWithFrac(`${left}${right}`, '', minorExponent, negative));
    }
    return results;
  }

  if (hasComma) {
    const commas = num.split(',');
    if (commas.length > 2) {
      if (/^\d{1,3}(?:,\d{3})+$/.test(num)) {
        pushUnique(parseIntegerWithFrac(num.replace(/,/g, ''), '', minorExponent, negative));
      }
      return results;
    }
    const [left = '', right = ''] = commas;
    if (right.length === 3 && /^\d{1,3}$/.test(left)) {
      pushUnique(parseIntegerWithFrac(`${left}${right}`, '', minorExponent, negative));
      if (minorExponent === 3) {
        pushUnique(parseIntegerWithFrac(left, right, minorExponent, negative));
      }
    } else {
      pushUnique(parseIntegerWithFrac(left, right, minorExponent, negative));
    }
    return results;
  }

  pushUnique(parseIntegerWithFrac(num, '', minorExponent, negative));
  return results;
}

const MONEY_TOKEN_RE =
  /(?<![A-Za-z0-9_.,-])\(?\s*(?:[-+]?\s*(?:[$€£¥₹]|(?:USD|EUR|GBP|INR|JPY|CAD|AUD|CHF|SGD|AED|SAR|KWD|BHD|OMR)\b)\s*[-+]?|[-+])?\s*\d+(?:[.,]\d+)*\s*\)?(?![\dA-Za-z_-]|[.,]\d)/gi;

function extractSourceMoneyValues(sourceText: string, minorExponent: number): Set<bigint> {
  const clean = stripInvisibleChars(sourceText);
  const values = new Set<bigint>();
  let match: RegExpExecArray | null;
  MONEY_TOKEN_RE.lastIndex = 0;
  while ((match = MONEY_TOKEN_RE.exec(clean)) !== null) {
    const token = match[0];
    for (const val of parseMonetaryTokenToMinor(token, minorExponent)) {
      values.add(val);
    }
  }
  return values;
}

function toCaseInsensitiveAsciiPattern(raw: string): string {
  return [...raw]
    .map((ch) => {
      if (/[a-zA-Z]/.test(ch)) {
        return `[${ch.toLowerCase()}${ch.toUpperCase()}]`;
      }
      return escapeRegExp(ch);
    })
    .join('');
}

function hasBoundedReference(sourceText: string, ref: string): boolean {
  const trimmed = stripInvisibleChars(ref).trim();
  if (!trimmed) return false;
  const cleanSource = stripInvisibleChars(sourceText);

  // When a reference ends in a digit, PDF column concatenation can abut a TitleCase word
  // like "PO-BM-18Bill To:" while blocking alphanumeric code extensions ("PO-BM-18A", "PO-BM-180", "PO-BM-18ab").
  const rightBoundary = /\d$/.test(trimmed)
    ? '(?:(?![A-Za-z0-9])|(?=[A-Z][a-z]))'
    : '(?![A-Za-z0-9])';

  const exactBounded = new RegExp(
    `(?<![A-Za-z0-9])${toCaseInsensitiveAsciiPattern(trimmed)}${rightBoundary}`,
  );
  if (exactBounded.test(cleanSource)) return true;

  const parts = trimmed.split(/[\s-]+/).filter(Boolean).map(toCaseInsensitiveAsciiPattern);
  if (parts.length > 1) {
    const flexBounded = new RegExp(
      `(?<![A-Za-z0-9])${parts.join('[\\s-]?')}${rightBoundary}`,
    );
    return flexBounded.test(cleanSource);
  }
  return false;
}

const CURRENCY_MARKERS: Record<string, RegExp> = {
  USD: /(?:\bUSD\b|\$)/i,
  EUR: /(?:\bEUR\b|€)/i,
  GBP: /(?:\bGBP\b|£)/i,
  INR: /(?:\bINR\b|₹)/i,
  JPY: /(?:\bJPY\b|¥)/i,
};

function hasCurrencyConflict(sourceText: string, currency: string): boolean {
  const cur = currency.trim().toUpperCase();
  const upperCodes = ['USD', 'EUR', 'GBP', 'INR', 'JPY', 'CAD', 'AUD', 'CHF', 'SGD', 'KWD', 'BHD', 'OMR'];
  const explicitCodes = upperCodes.filter((c) => new RegExp(`\\b${c}\\b`, 'i').test(sourceText));
  if (explicitCodes.length === 0) return false;
  const marker = CURRENCY_MARKERS[cur] ?? new RegExp(`\\b${escapeRegExp(cur)}\\b`, 'i');
  return !marker.test(sourceText);
}

function collectDtoTextForInjectionScan(dto: ExtractedInvoiceDto): string {
  const parts: string[] = [];
  if (dto.vendorName) parts.push(dto.vendorName);
  if (dto.invoiceNumber) parts.push(dto.invoiceNumber);
  for (const po of dto.poReferences) parts.push(po);
  for (const item of dto.lineItems) {
    if (item.description) parts.push(item.description);
    if (item.poNumber) parts.push(item.poNumber);
    if (item.itemCode) parts.push(item.itemCode);
  }
  if (dto.evidence) {
    for (const ev of Object.values(dto.evidence)) {
      if (ev?.snippet) parts.push(ev.snippet);
    }
  }
  return parts.join('\n');
}

export function detectInjectionInDto(dto: ExtractedInvoiceDto): PromptInjectionCheck {
  return detectPromptInjection(collectDtoTextForInjectionScan(dto));
}

/**
 * Deterministic grounding check: verifies extracted invoice number, PO references,
 * currency, and exact minor-unit amounts appear in the untrusted source text without
 * substring collisions (e.g. $100 will NEVER match $1,000.00), and flags prompt injection.
 */
export function verifyExtractionGrounding(
  dto: ExtractedInvoiceDto,
  sourceText: string,
  minorExponent = 2,
): GroundingResult {
  const sourceInj = detectPromptInjection(sourceText);
  const dtoInj = detectInjectionInDto(dto);
  const matchedInjectionPatterns = [
    ...new Set([...sourceInj.matchedPatterns, ...dtoInj.matchedPatterns]),
  ];
  const injectionDetected = matchedInjectionPatterns.length > 0;

  const ungroundedFields: string[] = [];

  if (dto.invoiceNumber && !hasBoundedReference(sourceText, dto.invoiceNumber)) {
    ungroundedFields.push('invoiceNumber');
  }

  for (const po of dto.poReferences) {
    if (po && !hasBoundedReference(sourceText, po)) {
      ungroundedFields.push(`poReference:${po}`);
    }
  }

  if (dto.currency && hasCurrencyConflict(sourceText, dto.currency)) {
    ungroundedFields.push('currency');
  }

  const sourceMoney = extractSourceMoneyValues(sourceText, minorExponent);

  if (dto.totalMinor !== null) {
    const targetTotal = BigInt(Math.trunc(dto.totalMinor));
    if (!sourceMoney.has(targetTotal)) {
      ungroundedFields.push('totalMinor');
    }
  }

  if (dto.taxMinor !== null && dto.taxMinor !== 0) {
    const targetTax = BigInt(Math.trunc(dto.taxMinor));
    if (!sourceMoney.has(targetTax)) {
      ungroundedFields.push('taxMinor');
    }
  }

  return {
    grounded: ungroundedFields.length === 0 && !injectionDetected,
    ungroundedFields,
    injectionDetected,
    ...(matchedInjectionPatterns.length > 0 ? { matchedInjectionPatterns } : {}),
  };
}
