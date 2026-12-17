import { describe, expect, it } from 'vitest';
import {
  asCurrencyCode,
  evaluateThreeWayMatch,
  Money,
  type InvoiceHeaderInput,
  type InvoiceLineInput,
  type PoLineInput,
} from '../index.js';

const USD = asCurrencyCode('USD');
const CAD = asCurrencyCode('CAD');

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
});
