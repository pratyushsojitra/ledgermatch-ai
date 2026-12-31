'use client';

import { useState } from 'react';
import { SplitTextReveal, TypewriterText } from './SplitTextReveal';

const PRECISION_EXAMPLES = [
  { code: 'USD', sample: '$5,202.00', minor: '520200n', exponent: '10^2 cents', formula: '504000n + 16200n = 520200n ✓' },
  { code: 'JPY', sample: '¥480,000', minor: '480000n', exponent: '10^0 yen', formula: '0-decimal exponent safe ✓' },
  { code: 'KWD', sample: 'KD 142.500', minor: '142500n', exponent: '10^3 fils', formula: '3-decimal exponent safe ✓' },
];

/**
 * Ventriloc-inspired sticky stacking architectural cards + Datashake live interactive widgets
 * ("dhime dhime" scroll stacking + typewriter mono subtitles + interactive precision tester).
 */
export function VentrilocStackingFeatures() {
  const [currencyIdx, setCurrencyIdx] = useState(0);
  const [boundaryTest, setBoundaryTest] = useState<'exact' | 'falseMatch'>('falseMatch');
  const activeCurrency = PRECISION_EXAMPLES[currencyIdx] ?? PRECISION_EXAMPLES[0]!;

  return (
    <section id="features" className="v-stack-section">
      <div className="container">
        <div className="v-stack-intro">
          <div className="bb-eyebrow mono">
            <span className="bb-chev">&lt;</span>
            <TypewriterText text="CORE ENGINEERING CAPABILITIES" />
            <span className="bb-chev">&gt;</span>
          </div>
          <SplitTextReveal
            as="h2"
            text="Every feature verified at the byte and ledger boundary."
            highlightWords={['byte', 'ledger', 'boundary']}
            className="bb-h2"
          />
        </div>

        <div className="v-stack-deck">
          {/* Sticky Card 01 */}
          <article className="v-stack-card" style={{ top: 82 }}>
            <div className="v-stack-left">
              <span className="mono v-stack-typewriter">
                <TypewriterText text="01 / ZERO-FLOAT FINANCIAL ARITHMETIC" />
              </span>
              <SplitTextReveal
                as="h3"
                text="Exact BigInt minor units across every currency."
                highlightWords={['BigInt', 'minor', 'units']}
                className="v-stack-h3"
                staggerMs={65}
              />
              <p>
                JavaScript floats turn <code>0.1 + 0.2</code> into rounding drift. LedgerMatch stores
                and compares every invoice, PO, tax rate, and tolerance delta in PostgreSQL exact
                numeric columns mapped to <code>BigInt</code> minor units.
              </p>
            </div>

            <div className="v-stack-widget">
              <div className="v-widget-head mono">
                <span>currency.precision.ts</span>
                <div className="v-chip-group">
                  {PRECISION_EXAMPLES.map((c, idx) => (
                    <button
                      key={c.code}
                      type="button"
                      className={`v-chip ${idx === currencyIdx ? 'active' : ''}`}
                      onClick={() => setCurrencyIdx(idx)}
                    >
                      {c.code}
                    </button>
                  ))}
                </div>
              </div>
              <div key={activeCurrency.code} className="v-widget-body mono lm-stage-swap">
                <div className="v-w-row">
                  <span>Display Amount</span>
                  <strong>{activeCurrency.sample}</strong>
                </div>
                <div className="v-w-row">
                  <span>Canonical Minor Unit</span>
                  <strong style={{ color: '#2456f5' }}>{activeCurrency.minor}</strong>
                </div>
                <div className="v-w-row">
                  <span>Scale Factor</span>
                  <span>{activeCurrency.exponent}</span>
                </div>
                <div className="v-w-pass">{activeCurrency.formula}</div>
              </div>
            </div>
          </article>

          {/* Sticky Card 02 */}
          <article className="v-stack-card v-stack-card-tint" style={{ top: 102 }}>
            <div className="v-stack-left">
              <span className="mono v-stack-typewriter">
                <TypewriterText text="02 / GROUNDING & PROMPT INJECTION GUARD" />
              </span>
              <SplitTextReveal
                as="h3"
                text="Boundary-strict extraction with fail-closed security."
                highlightWords={['Boundary-strict', 'fail-closed']}
                className="v-stack-h3"
                staggerMs={65}
              />
              <p>
                Extracted figures must match exact numeric token boundaries in raw document text.
                Hostile instructions hidden inside supplier PDFs halt automated extraction and move
                the bill straight into human quarantine.
              </p>
            </div>

            <div className="v-stack-widget">
              <div className="v-widget-head mono">
                <span>grounding.boundary.test</span>
                <div className="v-chip-group">
                  <button
                    type="button"
                    className={`v-chip ${boundaryTest === 'falseMatch' ? 'active' : ''}`}
                    onClick={() => setBoundaryTest('falseMatch')}
                  >
                    $48 vs $48,000
                  </button>
                  <button
                    type="button"
                    className={`v-chip ${boundaryTest === 'exact' ? 'active' : ''}`}
                    onClick={() => setBoundaryTest('exact')}
                  >
                    Punctuation ($48.00,)
                  </button>
                </div>
              </div>
              <div key={boundaryTest} className="v-widget-body mono lm-stage-swap">
                {boundaryTest === 'falseMatch' ? (
                  <>
                    <div className="v-w-row">
                      <span>Extracted Claim</span>
                      <strong>$48.00</strong>
                    </div>
                    <div className="v-w-row">
                      <span>Document Text</span>
                      <strong>Total Due: $48,000.00</strong>
                    </div>
                    <div className="v-w-block">REJECTED · Partial substring prevented</div>
                  </>
                ) : (
                  <>
                    <div className="v-w-row">
                      <span>Extracted Claim</span>
                      <strong>$48.00</strong>
                    </div>
                    <div className="v-w-row">
                      <span>Document Text</span>
                      <strong>Subtotal ($48.00,) verified</strong>
                    </div>
                    <div className="v-w-pass">GROUNDED ✓ Punctuation-safe match</div>
                  </>
                )}
              </div>
            </div>
          </article>

          {/* Sticky Card 03 */}
          <article className="v-stack-card" style={{ top: 122 }}>
            <div className="v-stack-left">
              <span className="mono v-stack-typewriter">
                <TypewriterText text="03 / MULTI-CLIENT GOVERNANCE & QBO SYNC" />
              </span>
              <SplitTextReveal
                as="h3"
                text="Row-locked PO concurrency and isolated client ledgers."
                highlightWords={['Row-locked', 'isolated']}
                className="v-stack-h3"
                staggerMs={65}
              />
              <p>
                Every tenant query executes under PostgreSQL 16 <code>FORCE ROW LEVEL SECURITY</code>
                . Parallel bill uploads lock PO lines inside transactions so cumulative billed
                quantities can never exceed approved contracts.
              </p>
            </div>

            <div className="v-stack-widget">
              <div className="v-widget-head mono">
                <span>multi-client.rls.matrix</span>
                <span className="bb-lint-pill green">VERIFIED</span>
              </div>
              <div className="v-widget-body mono">
                <div className="v-w-row">
                  <span>Client A · Apex Retail</span>
                  <span style={{ color: '#3f7d1c' }}>QBO Connected ✓</span>
                </div>
                <div className="v-w-row">
                  <span>Client B · Zenith Logistics</span>
                  <span style={{ color: '#2456f5' }}>RLS Isolated ✓</span>
                </div>
                <div className="v-w-row">
                  <span>Cross-Tenant Access</span>
                  <span style={{ color: '#dc2626' }}>0 rows (Blocked by DB)</span>
                </div>
                <div className="v-w-pass">AES-256-GCM + Intuit requestid active ✓</div>
              </div>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
