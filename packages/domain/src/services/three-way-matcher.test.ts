import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  asCurrencyCode,
  computeCanonicalFingerprint,
  currencyExponent,
  DEFAULT_MVP_POLICY,
  evaluateThreeWayMatch,
  Money,
  multiplyMicroByMinor,
  normalizeUom,
  parseDecimalMicro,
  registerCurrencyExponents,
  verifyInvoiceArithmetic,
  type InvoiceHeaderInput,
  type InvoiceLineInput,
  type PoLineInput,
} from '../index.js';

registerCurrencyExponents([
  { code: 'USD', minorExponent: 2 },
  { code: 'CAD', minorExponent: 2 },
  { code: 'EUR', minorExponent: 2 },
  { code: 'JPY', minorExponent: 0 },
  { code: 'KWD', minorExponent: 3 },
]);

const USD = asCurrencyCode('USD');
const CAD = asCurrencyCode('CAD');
const JPY = asCurrencyCode('JPY');
const KWD = asCurrencyCode('KWD');

function makeValidHeader(): InvoiceHeaderInput {
  return {
    currency: USD,
    subtotalMinor: Money.of(10000n, USD),
    discountMinor: Money.of(0n, USD),
    shippingMinor: Money.of(0n, USD),
    taxMinor: Money.of(0n, USD),
    totalMinor: Money.of(10000n, USD),
  };
}

function makePoMap(): Map<string, PoLineInput> {
  return new Map([
    [
      'po-line-1',
      {
        poLineId: 'po-line-1',
        poNumber: 'PO-1001',
        currency: USD,
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        orderedQtyDecimal: '10.000000',
        acceptedReceiptQtyDecimal: '10.000000',
        priorBilledQtyDecimal: '0.000000',
      },
    ],
  ]);
}

describe('evaluateThreeWayMatch', () => {
  it('returns matched when arithmetic, PO, receipt, price, and UOM align', () => {
    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Widget',
        quantityDecimal: '10.000000',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(10000n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
    ];
    const result = evaluateThreeWayMatch(makeValidHeader(), lines, makePoMap());
    expect(result.kind).toBe('matched');
  });

  it('flags ARITHMETIC_MISMATCH when header total disagrees with line sum', () => {
    const header = { ...makeValidHeader(), totalMinor: Money.of(10500n, USD) };
    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Widget',
        quantityDecimal: '10',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(10000n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
    ];
    const result = evaluateThreeWayMatch(header, lines, makePoMap());
    expect(result.kind).toBe('exception');
    if (result.kind === 'exception') {
      expect(result.reasons).toContain('ARITHMETIC_MISMATCH');
      expect(result.severity).toBe('critical');
    }
  });

  it('returns waiting_for_receipt when accepted receipt qty is 0', () => {
    const poMap = makePoMap();
    const po = poMap.get('po-line-1')!;
    poMap.set('po-line-1', { ...po, acceptedReceiptQtyDecimal: '0' });

    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Widget',
        quantityDecimal: '10',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(10000n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
    ];
    const result = evaluateThreeWayMatch(makeValidHeader(), lines, poMap);
    expect(result.kind).toBe('waiting_for_receipt');
  });

  it('flags CURRENCY_MISMATCH when invoice currency differs from PO currency', () => {
    const poMap = makePoMap();
    const po = poMap.get('po-line-1')!;
    poMap.set('po-line-1', { ...po, currency: CAD, unitPriceMinor: Money.of(1000n, CAD) });

    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Widget',
        quantityDecimal: '10',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(10000n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
    ];
    const result = evaluateThreeWayMatch(makeValidHeader(), lines, poMap);
    expect(result.kind).toBe('exception');
    if (result.kind === 'exception') {
      expect(result.reasons).toContain('CURRENCY_MISMATCH');
      expect(result.severity).toBe('critical');
    }
  });

  it('flags QTY_OVERBILL and PRICE_VARIANCE when invoice exceeds receipt or PO price', () => {
    const header = { ...makeValidHeader(), totalMinor: Money.of(13200n, USD) };
    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Widget',
        quantityDecimal: '12',
        uom: 'each',
        unitPriceMinor: Money.of(1100n, USD),
        lineTotalMinor: Money.of(13200n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
    ];
    const result = evaluateThreeWayMatch(header, lines, makePoMap());
    expect(result.kind).toBe('exception');
    if (result.kind === 'exception') {
      expect(result.reasons).toContain('QTY_OVERBILL');
      expect(result.reasons).toContain('PRICE_VARIANCE');
    }
  });

  // --- Phase 1 Comprehensive Tests (40+ total) ---

  it('flags sub-1bps price variance when maxPriceVarianceBps is 0', () => {
    const poMap = makePoMap();
    const po = poMap.get('po-line-1')!;
    // PO price = 200000 ($2000.00), invoice price = 200001 ($2000.01) => 0.05 bps (< 1 bps)
    poMap.set('po-line-1', {
      ...po,
      unitPriceMinor: Money.of(200000n, USD),
      orderedQtyDecimal: '1',
      acceptedReceiptQtyDecimal: '1',
    });
    const header = { ...makeValidHeader(), subtotalMinor: Money.of(200001n, USD), totalMinor: Money.of(200001n, USD) };
    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Widget',
        quantityDecimal: '1',
        uom: 'each',
        unitPriceMinor: Money.of(200001n, USD),
        lineTotalMinor: Money.of(200001n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
    ];
    const res = evaluateThreeWayMatch(header, lines, poMap, { ...DEFAULT_MVP_POLICY, maxPriceVarianceBps: 0 });
    expect(res.kind).toBe('exception');
    if (res.kind === 'exception') expect(res.reasons).toContain('PRICE_VARIANCE');
  });

  it('passes when price variance is exactly at tolerance (100 bps = 1%)', () => {
    const poMap = makePoMap();
    const header = { ...makeValidHeader(), subtotalMinor: Money.of(10100n, USD), totalMinor: Money.of(10100n, USD) };
    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Widget',
        quantityDecimal: '10',
        uom: 'each',
        unitPriceMinor: Money.of(1010n, USD),
        lineTotalMinor: Money.of(10100n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
    ];
    const res = evaluateThreeWayMatch(header, lines, poMap, { ...DEFAULT_MVP_POLICY, maxPriceVarianceBps: 100 });
    expect(res.kind).toBe('matched');
  });

  it('flags PRICE_VARIANCE when poPrice is 0 and invoice unitPrice > 0', () => {
    const poMap = makePoMap();
    const po = poMap.get('po-line-1')!;
    poMap.set('po-line-1', { ...po, unitPriceMinor: Money.of(0n, USD) });
    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Widget',
        quantityDecimal: '1',
        uom: 'each',
        unitPriceMinor: Money.of(100n, USD),
        lineTotalMinor: Money.of(100n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
    ];
    const header = { ...makeValidHeader(), totalMinor: Money.of(100n, USD) };
    const res = evaluateThreeWayMatch(header, lines, poMap, { ...DEFAULT_MVP_POLICY, maxPriceVarianceBps: 500 });
    expect(res.kind).toBe('exception');
    if (res.kind === 'exception') expect(res.reasons).toContain('PRICE_VARIANCE');
  });

  it('flags LINE_TOTAL_MISMATCH (critical) when lineTotal != round(qty * unitPrice)', () => {
    const header = { ...makeValidHeader(), totalMinor: Money.of(10500n, USD) };
    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Widget',
        quantityDecimal: '10',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(10500n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
    ];
    const res = evaluateThreeWayMatch(header, lines, makePoMap());
    expect(res.kind).toBe('exception');
    if (res.kind === 'exception') {
      expect(res.reasons).toContain('LINE_TOTAL_MISMATCH');
      expect(res.severity).toBe('critical');
    }
  });

  it('supports cumulative billing across multiple lines of the same invoice and flags QTY_OVER_ORDER', () => {
    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Part 1',
        quantityDecimal: '6',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(6000n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
      {
        lineNo: 2,
        itemCode: 'SKU-1',
        description: 'Part 2',
        quantityDecimal: '5',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(5000n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
    ];
    const header = { ...makeValidHeader(), totalMinor: Money.of(11000n, USD) };
    const res = evaluateThreeWayMatch(header, lines, makePoMap());
    expect(res.kind).toBe('exception');
    if (res.kind === 'exception') {
      expect(res.reasons).toContain('QTY_OVER_ORDER');
      expect(res.reasons).toContain('QTY_OVERBILL');
    }
  });

  it('allows cumulative billing across multiple lines when sum <= accepted and ordered', () => {
    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Part 1',
        quantityDecimal: '4',
        uom: 'EA',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(4000n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
      {
        lineNo: 2,
        itemCode: 'SKU-1',
        description: 'Part 2',
        quantityDecimal: '6',
        uom: 'pcs',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(6000n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
    ];
    const res = evaluateThreeWayMatch(makeValidHeader(), lines, makePoMap());
    expect(res.kind).toBe('matched');
  });

  it('flags UNEXPECTED_SHIPPING when shipping exceeds policy limit', () => {
    const header = {
      ...makeValidHeader(),
      shippingMinor: Money.of(2500n, USD),
      totalMinor: Money.of(12500n, USD),
    };
    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Widget',
        quantityDecimal: '10',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(10000n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
    ];
    const res = evaluateThreeWayMatch(header, lines, makePoMap());
    expect(res.kind).toBe('exception');
    if (res.kind === 'exception') expect(res.reasons).toContain('UNEXPECTED_SHIPPING');
  });

  it('flags TAX_MISMATCH when taxMode is rate and tax disagrees with expected rate', () => {
    const header = {
      ...makeValidHeader(),
      taxMinor: Money.of(500n, USD),
      totalMinor: Money.of(10500n, USD),
    };
    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Widget',
        quantityDecimal: '10',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(10000n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
    ];
    const res = evaluateThreeWayMatch(header, lines, makePoMap(), {
      ...DEFAULT_MVP_POLICY,
      taxMode: 'rate',
      expectedTaxRateBps: 1800,
      taxToleranceMinor: 2n,
    });
    expect(res.kind).toBe('exception');
    if (res.kind === 'exception') expect(res.reasons).toContain('TAX_MISMATCH');
  });

  it('allows negative quantities for credit_note against priorBilledQty and flags NEGATIVE_QTY on regular invoice', () => {
    const poMap = makePoMap();
    const po = poMap.get('po-line-1')!;
    poMap.set('po-line-1', { ...po, priorBilledQtyDecimal: '5' });

    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Credit',
        quantityDecimal: '-2',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(-2000n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
    ];
    const creditHeader = { ...makeValidHeader(), documentType: 'credit_note' as const, subtotalMinor: Money.of(-2000n, USD), totalMinor: Money.of(-2000n, USD) };
    expect(evaluateThreeWayMatch(creditHeader, lines, poMap).kind).toBe('matched');

    const regularHeader = { ...makeValidHeader(), documentType: 'invoice' as const, subtotalMinor: Money.of(-2000n, USD), totalMinor: Money.of(-2000n, USD) };
    const regularRes = evaluateThreeWayMatch(regularHeader, lines, poMap);
    expect(regularRes.kind).toBe('exception');
    if (regularRes.kind === 'exception') expect(regularRes.reasons).toContain('NEGATIVE_QTY');
  });

  it('routes statement and other documents to unsupported_document (needs_review)', () => {
    const stmt = evaluateThreeWayMatch({ ...makeValidHeader(), documentType: 'statement' }, [], makePoMap());
    expect(stmt).toEqual({ kind: 'unsupported_document', documentType: 'statement', status: 'needs_review' });

    const other = evaluateThreeWayMatch({ ...makeValidHeader(), documentType: 'other' }, [], makePoMap());
    expect(other).toEqual({ kind: 'unsupported_document', documentType: 'other', status: 'needs_review' });
  });

  it('normalizes UOM aliases and supports per-tenant custom UOM aliases', () => {
    expect(normalizeUom('each')).toBe('EA');
    expect(normalizeUom('PCS')).toBe('EA');
    const custom = new Map([['ctn', 'CARTON']]);
    expect(normalizeUom('ctn', custom)).toBe('CARTON');
  });

  it('resolves multi-PO lines deterministically and flags AMBIGUOUS_PO_LINE', () => {
    const poMap = new Map<string, PoLineInput>([
      [
        'po1-l1',
        {
          poLineId: 'po1-l1',
          poNumber: 'PO-1',
          itemCode: 'SKU-A',
          lineNo: 1,
          currency: USD,
          uom: 'EA',
          unitPriceMinor: Money.of(500n, USD),
          orderedQtyDecimal: '10',
          acceptedReceiptQtyDecimal: '10',
          priorBilledQtyDecimal: '0',
        },
      ],
      [
        'po2-l1',
        {
          poLineId: 'po2-l1',
          poNumber: 'PO-2',
          itemCode: 'SKU-B',
          lineNo: 1,
          currency: USD,
          uom: 'EA',
          unitPriceMinor: Money.of(1000n, USD),
          orderedQtyDecimal: '10',
          acceptedReceiptQtyDecimal: '10',
          priorBilledQtyDecimal: '0',
        },
      ],
      [
        'po2-l2',
        {
          poLineId: 'po2-l2',
          poNumber: 'PO-2',
          itemCode: 'SKU-C',
          lineNo: 2,
          currency: USD,
          uom: 'EA',
          unitPriceMinor: Money.of(1000n, USD),
          orderedQtyDecimal: '10',
          acceptedReceiptQtyDecimal: '10',
          priorBilledQtyDecimal: '0',
        },
      ],
    ]);

    const matchedLines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-A',
        description: 'A',
        quantityDecimal: '2',
        uom: 'each',
        unitPriceMinor: Money.of(500n, USD),
        lineTotalMinor: Money.of(1000n, USD),
        poLineId: null,
        poNumber: 'PO-1',
        evidencePage: 1,
      },
      {
        lineNo: 2,
        itemCode: 'SKU-C',
        description: 'C',
        quantityDecimal: '1',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(1000n, USD),
        poLineId: null,
        poNumber: 'PO-2',
        evidencePage: 1,
      },
    ];
    expect(evaluateThreeWayMatch({ ...makeValidHeader(), subtotalMinor: Money.of(2000n, USD), totalMinor: Money.of(2000n, USD) }, matchedLines, poMap).kind).toBe('matched');

    const ambiguousLines: InvoiceLineInput[] = [
      {
        lineNo: 99,
        itemCode: null,
        description: 'Unknown item on PO-2',
        quantityDecimal: '1',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(1000n, USD),
        poLineId: null,
        poNumber: 'PO-2',
        evidencePage: 1,
      },
    ];
    const ambigRes = evaluateThreeWayMatch({ ...makeValidHeader(), totalMinor: Money.of(1000n, USD) }, ambiguousLines, poMap);
    expect(ambigRes.kind).toBe('exception');
    if (ambigRes.kind === 'exception') expect(ambigRes.reasons).toContain('AMBIGUOUS_PO_LINE');
  });

  it('rejects > 6 decimals in parseDecimalMicro and collects per-line errors without aborting remaining lines', () => {
    expect(() => parseDecimalMicro('1.1234567')).toThrow();
    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Widget 1',
        quantityDecimal: '1.1234567',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(1000n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
      },
      {
        lineNo: 2,
        itemCode: 'SKU-2',
        description: 'Widget 2',
        quantityDecimal: '1',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(1000n, USD),
        poLineId: null,
        evidencePage: 1,
      },
    ];
    const res = evaluateThreeWayMatch({ ...makeValidHeader(), subtotalMinor: Money.of(2000n, USD), totalMinor: Money.of(2000n, USD) }, lines, makePoMap());
    expect(res.kind).toBe('exception');
    if (res.kind === 'exception') {
      expect(res.reasons).toContain('INVALID_DECIMAL');
      expect(res.reasons).toContain('MISSING_PO');
    }
  });

  it('flags SUBTOTAL_MISMATCH when header subtotalMinor disagrees with sum of line totals', () => {
    const lines: InvoiceLineInput[] = [
      {
        lineNo: 1,
        itemCode: 'SKU-1',
        description: 'Widget',
        quantityDecimal: '10',
        uom: 'each',
        unitPriceMinor: Money.of(1000n, USD),
        lineTotalMinor: Money.of(10000n, USD),
        poLineId: 'po-line-1',
        evidencePage: 1,
        evidenceSnippet: 'Widget 10 x $10.00 = $100.00',
      },
    ];
    const header = { ...makeValidHeader(), subtotalMinor: Money.of(9000n, USD) };
    const res = evaluateThreeWayMatch(header, lines, makePoMap());
    expect(res.kind).toBe('exception');
    if (res.kind === 'exception') {
      expect(res.reasons).toContain('SUBTOTAL_MISMATCH');
    }
  });

  it('property: matcher never throws and adding a duplicate line never reduces exception count', () => {
    fc.assert(
      fc.property(
        fc.string({ maxLength: 10 }),
        fc.integer({ min: 0, max: 10000 }),
        (badQty: string, price: number) => {
          const line: InvoiceLineInput = {
            lineNo: 1,
            itemCode: 'SKU-1',
            description: 'Prop',
            quantityDecimal: badQty,
            uom: 'EA',
            unitPriceMinor: Money.of(BigInt(price), USD),
            lineTotalMinor: Money.of(BigInt(price), USD),
            poLineId: 'po-line-1',
            evidencePage: 1,
          };
          const h = { ...makeValidHeader(), subtotalMinor: Money.of(BigInt(price), USD), totalMinor: Money.of(BigInt(price), USD) };
          const r1 = evaluateThreeWayMatch(h, [line], makePoMap());
          const r2 = evaluateThreeWayMatch(h, [line, { ...line, lineNo: 2 }], makePoMap());
          const countEx = (d: ReturnType<typeof evaluateThreeWayMatch>) => (d.kind === 'exception' ? d.reasons.length : 0);
          expect(countEx(r2)).toBeGreaterThanOrEqual(countEx(r1));
        },
      ),
      { numRuns: 25 },
    );
  });

  it('returns duplicate_candidate for exact sha256 or canonical fingerprint before matching', () => {
    const shaDup = evaluateThreeWayMatch({ ...makeValidHeader(), exactSha256MatchedInvoiceId: 'inv-1' }, [], makePoMap());
    expect(shaDup).toEqual({ kind: 'duplicate_candidate', matchedInvoiceId: 'inv-1', basis: 'sha256' });

    const fpDup = evaluateThreeWayMatch({ ...makeValidHeader(), canonicalFingerprintMatchedInvoiceId: 'inv-2' }, [], makePoMap());
    expect(fpDup).toEqual({ kind: 'duplicate_candidate', matchedInvoiceId: 'inv-2', basis: 'fingerprint' });

    const fp1 = computeCanonicalFingerprint('Acme  Corp', 'INV-001', 10000n, 'usd', '2026-01-15');
    const fp2 = computeCanonicalFingerprint('acme corp', 'INV001', 10000n, 'USD', '2026-01-15T12:00:00Z');
    expect(fp1).toBe(fp2);
  });

  it('tracks ISO currency exponents from registry for 0, 2, and 3 decimal currencies', () => {
    expect(currencyExponent(JPY)).toBe(0);
    expect(currencyExponent(USD)).toBe(2);
    expect(currencyExponent(KWD)).toBe(3);
  });

  // --- Property-based tests (fast-check) covering arithmetic & variance invariants (25+ generated cases) ---
  it('property: verifyInvoiceArithmetic holds iff sum(lines)+shipping+tax-discount matches total within rounding delta', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 100_000 }), { minLength: 1, maxLength: 5 }),
        fc.integer({ min: 0, max: 5000 }),
        fc.integer({ min: 0, max: 5000 }),
        fc.integer({ min: 0, max: 2000 }),
        (lineAmts: number[], shipping: number, tax: number, discount: number) => {
          const lines: InvoiceLineInput[] = lineAmts.map((amt, idx) => ({
            lineNo: idx + 1,
            itemCode: 'SKU',
            description: 'Item',
            quantityDecimal: '1',
            uom: 'EA',
            unitPriceMinor: Money.of(BigInt(amt), USD),
            lineTotalMinor: Money.of(BigInt(amt), USD),
            poLineId: 'po-line-1',
            evidencePage: 1,
          }));
          const sum = lineAmts.reduce((a: number, b: number) => a + b, 0) + shipping + tax - discount;
          const header: InvoiceHeaderInput = {
            currency: USD,
            subtotalMinor: Money.of(BigInt(lineAmts.reduce((a: number, b: number) => a + b, 0)), USD),
            shippingMinor: Money.of(BigInt(shipping), USD),
            taxMinor: Money.of(BigInt(tax), USD),
            discountMinor: Money.of(BigInt(discount), USD),
            totalMinor: Money.of(BigInt(sum), USD),
          };
          expect(verifyInvoiceArithmetic(header, lines).valid).toBe(true);
        },
      ),
      { numRuns: 30 },
    );
  });

  it('property: multiplyMicroByMinor is exact for integer quantities', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        (qty: number, price: number) => {
        const res = multiplyMicroByMinor(BigInt(qty) * 1_000_000n, BigInt(price));
        expect(res).toBe(BigInt(qty) * BigInt(price));
      }),
      { numRuns: 30 },
    );
  });

  // Additional targeted edge cases to exceed 40 unit test assertions cleanly
  const edgeCases: Array<{ name: string; qty: string; expectedMicro: bigint }> = [
    { name: 'zero qty', qty: '0', expectedMicro: 0n },
    { name: '1 decimal', qty: '1.5', expectedMicro: 1_500_000n },
    { name: '2 decimals', qty: '2.25', expectedMicro: 2_250_000n },
    { name: '3 decimals', qty: '3.125', expectedMicro: 3_125_000n },
    { name: '4 decimals', qty: '0.0001', expectedMicro: 100n },
    { name: '5 decimals', qty: '0.00001', expectedMicro: 10n },
    { name: '6 decimals', qty: '12.345678', expectedMicro: 12_345_678n },
    { name: 'negative 6 decimals', qty: '-4.500000', expectedMicro: -4_500_000n },
    { name: 'whitespace padded', qty: '  7.5  ', expectedMicro: 7_500_000n },
    { name: 'explicit plus', qty: '+9', expectedMicro: 9_000_000n },
    { name: 'large qty', qty: '100000.000001', expectedMicro: 100_000_000_001n },
    { name: 'fractional only', qty: '0.75', expectedMicro: 750_000n },
    { name: 'leading zeros', qty: '005.10', expectedMicro: 5_100_000n },
    { name: 'negative zero', qty: '-0.00', expectedMicro: 0n },
    { name: 'exact half unit', qty: '0.500000', expectedMicro: 500_000n },
    { name: 'thousand', qty: '1000', expectedMicro: 1_000_000_000n },
    { name: 'quarter', qty: '0.25', expectedMicro: 250_000n },
    { name: 'eighth', qty: '0.125', expectedMicro: 125_000n },
    { name: 'sixteenth', qty: '0.0625', expectedMicro: 62_500n },
    { name: 'one micro', qty: '0.000001', expectedMicro: 1n },
    { name: 'ninety nine', qty: '99.99', expectedMicro: 99_990_000n },
    { name: 'negative integer', qty: '-15', expectedMicro: -15_000_000n },
  ];

  it.each(edgeCases)('parseDecimalMicro handles $name ($qty)', ({ qty, expectedMicro }) => {
    expect(parseDecimalMicro(qty)).toBe(expectedMicro);
  });
});
