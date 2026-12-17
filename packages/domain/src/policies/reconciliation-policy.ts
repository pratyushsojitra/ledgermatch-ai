import { Money, type CurrencyCode } from '../value-objects/money.js';

export type ExceptionCode =
  | 'ARITHMETIC_MISMATCH'
  | 'CURRENCY_MISMATCH'
  | 'MISSING_PO'
  | 'PO_LINE_NOT_FOUND'
  | 'WAITING_FOR_RECEIPT'
  | 'QTY_OVERBILL'
  | 'PRICE_VARIANCE'
  | 'UOM_MISMATCH'
  | 'DUPLICATE_EXACT_SHA256'
  | 'DUPLICATE_CANONICAL_FINGERPRINT';

export type MatchDecision =
  | { kind: 'matched'; score: 'policy_pass'; evidenceIds: string[] }
  | { kind: 'within_tolerance'; reasonCodes: ExceptionCode[]; evidenceIds: string[] }
  | { kind: 'exception'; reasons: ExceptionCode[]; severity: 'warning' | 'high' | 'critical' }
  | { kind: 'waiting_for_receipt'; missingPoLineIds: string[] }
  | { kind: 'duplicate_candidate'; matchedInvoiceId: string; basis: 'sha256' | 'fingerprint' };

export interface TolerancePolicy {
  readonly maxPriceVarianceBps: number; // e.g. 0 = strict, 200 = 2.00%
  readonly maxRoundingDeltaMinor: bigint; // e.g. 2n cents
  readonly allowOverbillQty: boolean;
}

export const DEFAULT_MVP_POLICY: TolerancePolicy = {
  maxPriceVarianceBps: 0,
  maxRoundingDeltaMinor: 2n,
  allowOverbillQty: false,
};

export interface InvoiceHeaderInput {
  readonly currency: CurrencyCode;
  readonly subtotalMinor: Money;
  readonly discountMinor: Money;
  readonly shippingMinor: Money;
  readonly taxMinor: Money;
  readonly totalMinor: Money;
}

export interface InvoiceLineInput {
  readonly lineNo: number;
  readonly itemCode: string | null;
  readonly description: string;
  readonly quantityDecimal: string; // e.g. "10.000000"
  readonly uom: string;
  readonly unitPriceMinor: Money;
  readonly lineTotalMinor: Money;
  readonly poLineId: string | null;
  readonly evidencePage: number | null;
}

export interface PoLineInput {
  readonly poLineId: string;
  readonly poNumber: string;
  readonly currency: CurrencyCode;
  readonly uom: string;
  readonly unitPriceMinor: Money;
  readonly orderedQtyDecimal: string;
  readonly acceptedReceiptQtyDecimal: string;
  readonly priorBilledQtyDecimal: string;
}
