import { Money, type CurrencyCode } from '../value-objects/money.js';

export type DocumentType = 'invoice' | 'credit_note' | 'statement' | 'other';

export type ExceptionCode =
  | 'ARITHMETIC_MISMATCH'
  | 'SUBTOTAL_MISMATCH'
  | 'LINE_TOTAL_MISMATCH'
  | 'CURRENCY_MISMATCH'
  | 'INVALID_DECIMAL'
  | 'MISSING_PO'
  | 'PO_LINE_NOT_FOUND'
  | 'AMBIGUOUS_PO_LINE'
  | 'WAITING_FOR_RECEIPT'
  | 'QTY_OVERBILL'
  | 'QTY_OVER_ORDER'
  | 'NEGATIVE_QTY'
  | 'PRICE_VARIANCE'
  | 'UOM_MISMATCH'
  | 'VENDOR_MISMATCH'
  | 'UNEXPECTED_SHIPPING'
  | 'TAX_MISMATCH'
  | 'DUPLICATE_EXACT_SHA256'
  | 'DUPLICATE_CANONICAL_FINGERPRINT'
  | 'UNSUPPORTED_DOCUMENT';

export type MatchDecision =
  | { kind: 'matched'; score: 'policy_pass'; evidenceIds: string[] }
  | { kind: 'within_tolerance'; reasonCodes: ExceptionCode[]; evidenceIds: string[] }
  | { kind: 'exception'; reasons: ExceptionCode[]; severity: 'warning' | 'high' | 'critical' }
  | { kind: 'waiting_for_receipt'; missingPoLineIds: string[] }
  | { kind: 'duplicate_candidate'; matchedInvoiceId: string; basis: 'sha256' | 'fingerprint' }
  | { kind: 'unsupported_document'; documentType: 'statement' | 'other'; status: 'needs_review' };

export interface TolerancePolicy {
  readonly maxPriceVarianceBps: number; // e.g. 0 = strict, 200 = 2.00%
  readonly maxRoundingDeltaMinor: bigint; // e.g. 2n cents
  readonly maxLineRoundingDeltaMinor?: bigint;
  readonly allowOverbillQty: boolean;
  readonly allowShippingWithoutPo?: boolean;
  readonly maxShippingPctOfSubtotalBps?: number; // e.g. 1000 = 10%
  readonly taxMode?: 'none' | 'any' | 'rate';
  readonly expectedTaxRateBps?: number;
  readonly taxToleranceMinor?: bigint;
  readonly uomAliases?: ReadonlyMap<string, string>;
}

export const DEFAULT_MVP_POLICY: TolerancePolicy = {
  maxPriceVarianceBps: 0,
  maxRoundingDeltaMinor: 2n,
  maxLineRoundingDeltaMinor: 1n,
  allowOverbillQty: false,
  allowShippingWithoutPo: false,
  maxShippingPctOfSubtotalBps: 1000,
  taxMode: 'any',
  taxToleranceMinor: 2n,
};

export interface InvoiceHeaderInput {
  readonly documentType?: DocumentType;
  readonly currency: CurrencyCode;
  readonly subtotalMinor: Money;
  readonly discountMinor: Money;
  readonly shippingMinor: Money;
  readonly taxMinor: Money;
  readonly totalMinor: Money;
  readonly vendorName?: string;
  readonly invoiceNumber?: string;
  readonly invoiceDate?: string;
  readonly exactSha256MatchedInvoiceId?: string | null;
  readonly canonicalFingerprintMatchedInvoiceId?: string | null;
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
  readonly poNumber?: string | null;
  readonly evidencePage: number | null;
  readonly evidenceSnippet?: string | null;
}

export interface PoLineInput {
  readonly poLineId: string;
  readonly poNumber: string;
  readonly vendorName?: string | null;
  readonly itemCode?: string | null;
  readonly lineNo?: number | null;
  readonly currency: CurrencyCode;
  readonly uom: string;
  readonly unitPriceMinor: Money;
  readonly orderedQtyDecimal: string;
  readonly acceptedReceiptQtyDecimal: string;
  readonly priorBilledQtyDecimal: string;
}
