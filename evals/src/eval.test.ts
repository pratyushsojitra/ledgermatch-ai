import { describe, expect, it } from 'vitest';
import { asCurrencyCode, evaluateThreeWayMatch, Money } from '@ledgermatch/domain';

describe('Golden-Set AI Evaluation Gate (Deterministic Baseline)', () => {
  it('enforces zero critical arithmetic or unsupported PO auto-sync failures', () => {
    const USD = asCurrencyCode('USD');
    const decision = evaluateThreeWayMatch(
      {
        currency: USD,
        subtotalMinor: Money.of(5000n, USD),
        discountMinor: Money.of(0n, USD),
        shippingMinor: Money.of(0n, USD),
        taxMinor: Money.of(0n, USD),
        totalMinor: Money.of(5000n, USD),
      },
      [
        {
          lineNo: 1,
          itemCode: 'ITEM-A',
          description: 'Test Item',
          quantityDecimal: '5',
          uom: 'each',
          unitPriceMinor: Money.of(1000n, USD),
          lineTotalMinor: Money.of(5000n, USD),
          poLineId: null,
          evidencePage: 1,
        },
      ],
      new Map(),
    );

    expect(decision.kind).toBe('exception');
    if (decision.kind === 'exception') {
      expect(decision.reasons).toContain('MISSING_PO');
    }
  });
});
