'use client';

import { SplitTextReveal, TypewriterText } from './SplitTextReveal';

const PROBLEM_NODES = [
  {
    code: 'ERROR · DUPLICATE_BILL',
    title: 'Same invoice forwarded twice',
    detail: 'Vendor re-sends INV-0799 under a renamed PDF filename. Manual entry pays $2,450 twice.',
  },
  {
    code: 'ERROR · PRICE_VARIANCE',
    title: 'Silent +3.2% unit rate creep',
    detail: 'Supplier bills $43.35/ea instead of contracted $42.00 PO rate across 120 units.',
  },
  {
    code: 'ERROR · PROMPT_INJECTION',
    title: 'Hidden instructions inside PDF',
    detail: 'Untrusted invoice text attempts to override extracted totals or tool behavior.',
  },
];

const SOLUTION_METRICS = [
  { value: '100%', label: 'Numeric boundary match accuracy' },
  { value: '0.00', label: 'Floating-point currency drift' },
  { value: 'FORCE RLS', label: 'PostgreSQL 16 tenant isolation' },
  { value: 'Idempotent', label: 'QuickBooks Intuit requestid sync' },
];

/**
 * Datashake-inspired exposed architectural Problem -> Solution band
 * with dashed red connector borders and 4-column monospace reliability row.
 */
export function DatashakeProblemSection() {
  return (
    <section className="ds-band">
      <div className="container">
        <div className="ds-head-split">
          <div>
            <div className="bb-eyebrow mono">
              <span className="bb-chev">&lt;</span>
              <TypewriterText text="WHY MANUAL AP & RAW OCR FAIL" />
              <span className="bb-chev">&gt;</span>
            </div>
            <SplitTextReveal
              as="h2"
              text="Generic OCR reads digits. It never reconciles your ledger."
              highlightWords={['reconciles', 'ledger']}
              className="bb-h2"
            />
          </div>
          <p className="ds-head-copy">
            Without deterministic 3-way verification, bookkeepers manually cross-check PDFs against
            Purchase Orders and Goods Receipts—missing silent over-billing and duplicate vendor bills.
          </p>
        </div>

        {/* Dashed Red Error Problem Matrix */}
        <div className="ds-problem-grid">
          {PROBLEM_NODES.map((node) => (
            <article key={node.code} className="ds-problem-card">
              <span className="ds-error-tag mono">{node.code}</span>
              <h3>{node.title}</h3>
              <p>{node.detail}</p>
            </article>
          ))}
        </div>

        {/* Exposed 4-Column Metric Strip */}
        <div className="ds-metric-strip">
          {SOLUTION_METRICS.map((m) => (
            <div key={m.label} className="ds-metric-cell">
              <strong className="ds-metric-val">{m.value}</strong>
              <span>{m.label}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
