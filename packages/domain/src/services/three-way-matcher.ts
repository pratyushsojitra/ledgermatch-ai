import {
  DEFAULT_MVP_POLICY,
  type ExceptionCode,
  type InvoiceHeaderInput,
  type InvoiceLineInput,
  type MatchDecision,
  type PoLineInput,
  type TolerancePolicy,
} from '../policies/reconciliation-policy.js';
import {
  CurrencyMismatchError,
  InvalidCurrencyError,
  Money,
  multiplyMicroByMinor,
} from '../value-objects/money.js';

const DEFAULT_UOM_ALIASES = new Map<string, string>([
  ['ea', 'EA'],
  ['each', 'EA'],
  ['pc', 'EA'],
  ['pcs', 'EA'],
  ['piece', 'EA'],
  ['pieces', 'EA'],
  ['unit', 'EA'],
  ['units', 'EA'],
  ['kg', 'KG'],
  ['kgs', 'KG'],
  ['kilogram', 'KG'],
  ['kilograms', 'KG'],
  ['lb', 'LB'],
  ['lbs', 'LB'],
  ['pound', 'LB'],
  ['box', 'BOX'],
  ['bx', 'BOX'],
  ['boxes', 'BOX'],
  ['cs', 'CASE'],
  ['case', 'CASE'],
  ['cases', 'CASE'],
  ['hr', 'HR'],
  ['hrs', 'HR'],
  ['hour', 'HR'],
  ['hours', 'HR'],
  ['mo', 'MO'],
  ['month', 'MO'],
  ['months', 'MO'],
]);

export function normalizeUom(
  uom: string,
  tenantAliases?: ReadonlyMap<string, string>,
): string {
  const clean = uom.trim().toLowerCase();
  if (!clean) return '';
  if (tenantAliases?.has(clean)) {
    return tenantAliases.get(clean)!.toUpperCase();
  }
  if (DEFAULT_UOM_ALIASES.has(clean)) {
    return DEFAULT_UOM_ALIASES.get(clean)!;
  }
  return clean.toUpperCase();
}

export function computeCanonicalFingerprint(
  vendorName: string,
  invoiceNumber: string,
  totalMinor: bigint,
  currency: string,
  invoiceDate: string,
): string {
  return [
    vendorName.trim().toLowerCase().replace(/\s+/g, ' '),
    invoiceNumber.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''),
    totalMinor.toString(),
    currency.trim().toUpperCase(),
    invoiceDate.trim().slice(0, 10),
  ].join('|');
}

/**
 * Parses a decimal string into scaled integer micro-units (10^6) to avoid IEEE-754 float errors.
 * Rejects strings with more than 6 decimal places instead of silently truncating.
 */
export function parseDecimalMicro(value: string): bigint {
  const trimmed = value.trim();
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid decimal string: ${value}`);
  }
  const fracRaw = match[3] ?? '';
  if (fracRaw.length > 6) {
    throw new Error(`Invalid decimal string (exceeds 6 decimals): ${value}`);
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const intPart = BigInt(match[2] ?? '0');
  const fracPart = BigInt(fracRaw.padEnd(6, '0'));
  return sign * (intPart * 1_000_000n + fracPart);
}

/**
 * Deterministic arithmetic check:
 * sum(lineTotals) + shipping + tax - discount == header.totalMinor (within currency rounding delta).
 */
export function verifyInvoiceArithmetic(
  header: InvoiceHeaderInput,
  lines: readonly InvoiceLineInput[],
  policy: TolerancePolicy = DEFAULT_MVP_POLICY,
): { valid: boolean; deltaMinor: bigint } {
  let lineSum = Money.zero(header.currency);
  for (const line of lines) {
    lineSum = lineSum.add(line.lineTotalMinor);
  }
  const computedTotal = lineSum
    .add(header.shippingMinor)
    .add(header.taxMinor)
    .subtract(header.discountMinor);

  const deltaMinor = computedTotal.subtract(header.totalMinor).abs().minor;
  return {
    valid: deltaMinor <= policy.maxRoundingDeltaMinor,
    deltaMinor,
  };
}

function resolvePoLineForInvoiceLine(
  line: InvoiceLineInput,
  poLinesById: ReadonlyMap<string, PoLineInput>,
): { poLine: PoLineInput | null; code: ExceptionCode | null } {
  if (line.poLineId) {
    const direct = poLinesById.get(line.poLineId);
    if (!direct) return { poLine: null, code: 'PO_LINE_NOT_FOUND' };
    return { poLine: direct, code: null };
  }

  if (!line.poNumber) {
    return { poLine: null, code: 'MISSING_PO' };
  }

  const targetPo = line.poNumber.trim().toLowerCase();
  const candidates = [...poLinesById.values()].filter(
    (p) => p.poNumber.trim().toLowerCase() === targetPo,
  );
  if (candidates.length === 0) {
    return { poLine: null, code: 'PO_LINE_NOT_FOUND' };
  }

  if (line.itemCode) {
    const codeLower = line.itemCode.trim().toLowerCase();
    const byItem = candidates.filter(
      (p) => (p.itemCode ?? '').trim().toLowerCase() === codeLower,
    );
    if (byItem.length === 1) return { poLine: byItem[0]!, code: null };
    if (byItem.length > 1) return { poLine: null, code: 'AMBIGUOUS_PO_LINE' };
  }

  const byLineNo = candidates.filter((p) => p.lineNo != null && p.lineNo === line.lineNo);
  if (byLineNo.length === 1) return { poLine: byLineNo[0]!, code: null };
  if (candidates.length === 1) return { poLine: candidates[0]!, code: null };

  return { poLine: null, code: 'AMBIGUOUS_PO_LINE' };
}

/**
 * Pure deterministic 3-way match engine (Invoice vs PO vs Accepted Receipt).
 * AI never approves or alters math; all rules run here in TypeScript.
 * Never throws on bad data: currency/decimal errors become exception decisions.
 */
export function evaluateThreeWayMatch(
  header: InvoiceHeaderInput,
  lines: readonly InvoiceLineInput[],
  poLinesById: ReadonlyMap<string, PoLineInput>,
  policy: TolerancePolicy = DEFAULT_MVP_POLICY,
): MatchDecision {
  // 0. Duplicate check before any reconciliation
  if (header.exactSha256MatchedInvoiceId) {
    return {
      kind: 'duplicate_candidate',
      matchedInvoiceId: header.exactSha256MatchedInvoiceId,
      basis: 'sha256',
    };
  }
  if (header.canonicalFingerprintMatchedInvoiceId) {
    return {
      kind: 'duplicate_candidate',
      matchedInvoiceId: header.canonicalFingerprintMatchedInvoiceId,
      basis: 'fingerprint',
    };
  }

  // 0b. Unsupported document types (statements / other) must not be reconciled as invoices
  const docType = header.documentType ?? 'invoice';
  if (docType === 'statement' || docType === 'other') {
    return {
      kind: 'unsupported_document',
      documentType: docType,
      status: 'needs_review',
    };
  }

  const reasons: ExceptionCode[] = [];
  const missingReceipts: string[] = [];

  try {
    // 1. Independent header arithmetic & subtotal verification
    const arithmetic = verifyInvoiceArithmetic(header, lines, policy);
    if (!arithmetic.valid) {
      reasons.push('ARITHMETIC_MISMATCH');
    }

    let computedLineSum = Money.zero(header.currency);
    for (const line of lines) {
      if (line.lineTotalMinor.currency === header.currency) {
        computedLineSum = computedLineSum.add(line.lineTotalMinor);
      }
    }
    if (lines.length > 0) {
      const subtotalDelta = computedLineSum.subtract(header.subtotalMinor).abs().minor;
      if (subtotalDelta > policy.maxRoundingDeltaMinor) {
        reasons.push('SUBTOTAL_MISMATCH');
      }
    }

    // 1b. Header shipping & tax policy verification (using computed line sum as tax base)
    if (header.shippingMinor.minor > 0n) {
      const allowShipping = policy.allowShippingWithoutPo ?? false;
      const maxPctBps = policy.maxShippingPctOfSubtotalBps ?? 1000;
      const subAbs = computedLineSum.abs().minor;
      if (!allowShipping && header.shippingMinor.minor * 10_000n > BigInt(maxPctBps) * subAbs) {
        reasons.push('UNEXPECTED_SHIPPING');
      } else if (!allowShipping && maxPctBps === 0) {
        reasons.push('UNEXPECTED_SHIPPING');
      }
    }

    const taxMode = policy.taxMode ?? 'any';
    if (taxMode === 'none' && header.taxMinor.minor !== 0n) {
      reasons.push('TAX_MISMATCH');
    } else if (taxMode === 'rate' && policy.expectedTaxRateBps !== undefined) {
      const taxableBase = computedLineSum.subtract(header.discountMinor).minor;
      const expectedTax = (taxableBase * BigInt(policy.expectedTaxRateBps) + 5000n) / 10_000n;
      const taxDelta =
        header.taxMinor.minor >= expectedTax
          ? header.taxMinor.minor - expectedTax
          : expectedTax - header.taxMinor.minor;
      if (taxDelta > (policy.taxToleranceMinor ?? 2n)) {
        reasons.push('TAX_MISMATCH');
      }
    }

    // Track cumulative invoiced quantity per PO line across lines of this invoice
    const runningBilledByPoLine = new Map<string, bigint>();
    const lineRoundingTol = policy.maxLineRoundingDeltaMinor ?? policy.maxRoundingDeltaMinor;

    // 2. Line-by-line PO, Receipt, Line Total, UOM, Qty, and Exact Price verification
    for (const line of lines) {
      if (line.unitPriceMinor.currency !== header.currency || line.lineTotalMinor.currency !== header.currency) {
        reasons.push('CURRENCY_MISMATCH');
        continue;
      }

      let invoiceQtyMicro: bigint;
      try {
        invoiceQtyMicro = parseDecimalMicro(line.quantityDecimal);
      } catch {
        reasons.push('INVALID_DECIMAL');
        continue;
      }

      if (invoiceQtyMicro < 0n && docType !== 'credit_note') {
        reasons.push('NEGATIVE_QTY');
        continue;
      }

      // Per-line total check: lineTotal == round(qty * unitPrice)
      const expectedLineTotal = multiplyMicroByMinor(invoiceQtyMicro, line.unitPriceMinor.minor);
      const lineTotalDelta =
        line.lineTotalMinor.minor >= expectedLineTotal
          ? line.lineTotalMinor.minor - expectedLineTotal
          : expectedLineTotal - line.lineTotalMinor.minor;
      if (lineTotalDelta > lineRoundingTol) {
        reasons.push('LINE_TOTAL_MISMATCH');
      }

      const resolved = resolvePoLineForInvoiceLine(line, poLinesById);
      if (!resolved.poLine) {
        reasons.push(resolved.code ?? 'PO_LINE_NOT_FOUND');
        continue;
      }
      const poLine = resolved.poLine;

      if (poLine.currency !== header.currency) {
        reasons.push('CURRENCY_MISMATCH');
        continue;
      }

      if (
        header.vendorName &&
        poLine.vendorName &&
        header.vendorName.trim().toLowerCase() !== poLine.vendorName.trim().toLowerCase()
      ) {
        reasons.push('VENDOR_MISMATCH');
      }

      const normInvUom = normalizeUom(line.uom, policy.uomAliases);
      const normPoUom = normalizeUom(poLine.uom, policy.uomAliases);
      if (!normInvUom || !normPoUom || normInvUom !== normPoUom) {
        reasons.push('UOM_MISMATCH');
        continue;
      }

      const orderedMicro = parseDecimalMicro(poLine.orderedQtyDecimal);
      const acceptedMicro = parseDecimalMicro(poLine.acceptedReceiptQtyDecimal);
      const priorBilledMicro = parseDecimalMicro(poLine.priorBilledQtyDecimal);
      const runningMicro = runningBilledByPoLine.get(poLine.poLineId) ?? 0n;
      runningBilledByPoLine.set(poLine.poLineId, runningMicro + invoiceQtyMicro);

      if (docType === 'credit_note') {
        if (invoiceQtyMicro >= 0n) {
          // Positive credit note line is unusual; validate against ordered
          if (priorBilledMicro + runningMicro + invoiceQtyMicro > orderedMicro) {
            reasons.push('QTY_OVER_ORDER');
          }
        } else {
          const creditAbs = -invoiceQtyMicro;
          if (creditAbs > priorBilledMicro) {
            reasons.push('NEGATIVE_QTY');
          }
        }
      } else {
        if (acceptedMicro <= 0n || acceptedMicro - priorBilledMicro <= 0n) {
          missingReceipts.push(poLine.poLineId);
          continue;
        }

        const cumulativeBilled = priorBilledMicro + runningMicro + invoiceQtyMicro;
        if (cumulativeBilled > orderedMicro) {
          reasons.push('QTY_OVER_ORDER');
        }
        if (cumulativeBilled > acceptedMicro && !policy.allowOverbillQty) {
          reasons.push('QTY_OVERBILL');
        }
      }

      // Exact price variance check without floor division:
      // priceDelta * 10000n > BigInt(maxPriceVarianceBps) * poPrice
      const priceDelta = line.unitPriceMinor.subtract(poLine.unitPriceMinor).abs().minor;
      if (priceDelta > 0n) {
        const poPrice = poLine.unitPriceMinor.minor;
        if (poPrice === 0n || priceDelta * 10_000n > BigInt(policy.maxPriceVarianceBps) * poPrice) {
          reasons.push('PRICE_VARIANCE');
        }
      }
    }
  } catch (err) {
    if (err instanceof CurrencyMismatchError || err instanceof InvalidCurrencyError) {
      reasons.push('CURRENCY_MISMATCH');
    } else {
      reasons.push('INVALID_DECIMAL');
    }
  }

  const uniqueReasons = [...new Set(reasons)];
  if (uniqueReasons.length > 0) {
    const hasCritical =
      uniqueReasons.includes('CURRENCY_MISMATCH') ||
      uniqueReasons.includes('ARITHMETIC_MISMATCH') ||
      uniqueReasons.includes('LINE_TOTAL_MISMATCH') ||
      uniqueReasons.includes('INVALID_DECIMAL');
    return {
      kind: 'exception',
      reasons: uniqueReasons,
      severity: hasCritical ? 'critical' : 'high',
    };
  }

  if (missingReceipts.length > 0) {
    return {
      kind: 'waiting_for_receipt',
      missingPoLineIds: [...new Set(missingReceipts)],
    };
  }

  return {
    kind: 'matched',
    score: 'policy_pass',
    evidenceIds: lines.map((l) =>
      l.evidenceSnippet
        ? `p${l.evidencePage ?? 0}:${l.evidenceSnippet.slice(0, 80)}`
        : `p${l.evidencePage ?? 0}:line-${l.lineNo}`,
    ),
  };
}
