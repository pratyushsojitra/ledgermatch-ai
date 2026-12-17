import {
  DEFAULT_MVP_POLICY,
  type ExceptionCode,
  type InvoiceHeaderInput,
  type InvoiceLineInput,
  type MatchDecision,
  type PoLineInput,
  type TolerancePolicy,
} from '../policies/reconciliation-policy.js';
import { Money } from '../value-objects/money.js';

/**
 * Parses a decimal string into scaled integer micro-units (10^6) to avoid IEEE-754 float errors.
 */
export function parseDecimalMicro(value: string): bigint {
  const trimmed = value.trim();
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid decimal string: ${value}`);
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const intPart = BigInt(match[2] ?? '0');
  const fracRaw = (match[3] ?? '').slice(0, 6).padEnd(6, '0');
  const fracPart = BigInt(fracRaw);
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

/**
 * Pure deterministic 3-way match engine (Invoice vs PO vs Accepted Receipt).
 * AI never approves or alters math; all rules run here in TypeScript.
 */
export function evaluateThreeWayMatch(
  header: InvoiceHeaderInput,
  lines: readonly InvoiceLineInput[],
  poLinesById: ReadonlyMap<string, PoLineInput>,
  policy: TolerancePolicy = DEFAULT_MVP_POLICY,
): MatchDecision {
  const reasons: ExceptionCode[] = [];
  const missingReceipts: string[] = [];

  // 1. Independent arithmetic verification
  const arithmetic = verifyInvoiceArithmetic(header, lines, policy);
  if (!arithmetic.valid) {
    reasons.push('ARITHMETIC_MISMATCH');
  }

  // 2. Line-by-line PO & Receipt verification
  for (const line of lines) {
    if (!line.poLineId) {
      reasons.push('MISSING_PO');
      continue;
    }
    const poLine = poLinesById.get(line.poLineId);
    if (!poLine) {
      reasons.push('PO_LINE_NOT_FOUND');
      continue;
    }

    if (poLine.currency !== header.currency) {
      reasons.push('CURRENCY_MISMATCH');
      continue;
    }

    if (line.uom.trim().toLowerCase() !== poLine.uom.trim().toLowerCase()) {
      reasons.push('UOM_MISMATCH');
      continue;
    }

    const acceptedMicro = parseDecimalMicro(poLine.acceptedReceiptQtyDecimal);
    const priorBilledMicro = parseDecimalMicro(poLine.priorBilledQtyDecimal);
    const remainingReceiptMicro = acceptedMicro - priorBilledMicro;

    if (acceptedMicro <= 0n || remainingReceiptMicro <= 0n) {
      missingReceipts.push(poLine.poLineId);
      continue;
    }

    const invoiceQtyMicro = parseDecimalMicro(line.quantityDecimal);
    if (invoiceQtyMicro > remainingReceiptMicro && !policy.allowOverbillQty) {
      reasons.push('QTY_OVERBILL');
    }

    // Price check in minor units (basis points)
    const priceDelta = line.unitPriceMinor.subtract(poLine.unitPriceMinor).abs().minor;
    if (priceDelta > 0n) {
      const poPrice = poLine.unitPriceMinor.minor;
      const varianceBps = poPrice > 0n ? Number((priceDelta * 10_000n) / poPrice) : 10_000;
      if (varianceBps > policy.maxPriceVarianceBps) {
        reasons.push('PRICE_VARIANCE');
      }
    }
  }

  const uniqueReasons = [...new Set(reasons)];
  if (uniqueReasons.length > 0) {
    const hasCritical =
      uniqueReasons.includes('CURRENCY_MISMATCH') ||
      uniqueReasons.includes('ARITHMETIC_MISMATCH');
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
    evidenceIds: lines.map((l) => `line-${l.lineNo}-p${l.evidencePage ?? 0}`),
  };
}
