'use client';

import { useEffect, useState } from 'react';

type DemoStage = 'extract' | 'exception' | 'synced';

const STAGES: Array<{
  id: DemoStage;
  step: string;
  label: string;
  badge: string;
  badgeTone: 'neutral' | 'warn' | 'ok';
  invoice: string;
  vendor: string;
  poRef: string;
  poPrice: string;
  invPrice: string;
  receiptQty: string;
  note: string;
}> = [
  {
    id: 'extract',
    step: '01',
    label: 'PDF Grounded',
    badge: 'SHA-256 + EVIDENCE',
    badgeTone: 'neutral',
    invoice: 'INV-2026-0842',
    vendor: 'Acme Industrial Supply',
    poRef: 'PO-1049 · Page 1, Line 2',
    poPrice: '$42.00 / unit',
    invPrice: '$43.35 / unit',
    receiptQty: '120 / 120 accepted',
    note: 'Every amount & PO reference verified against raw PDF text before matching.',
  },
  {
    id: 'exception',
    step: '02',
    label: 'Variance Flagged',
    badge: 'PRICE_VARIANCE (+3.2%)',
    badgeTone: 'warn',
    invoice: 'INV-2026-0842',
    vendor: 'Acme Industrial Supply',
    poRef: 'PO-1049 · Tolerance 1.0%',
    poPrice: '$42.00 / unit',
    invPrice: '$43.35 / unit (+$162.00)',
    receiptQty: '120 / 120 accepted',
    note: 'Exceeds client tolerance. Routed to human review — never auto-posted to QBO.',
  },
  {
    id: 'synced',
    step: '03',
    label: 'Approved & Synced',
    badge: 'SYNCED TO QUICKBOOKS',
    badgeTone: 'ok',
    invoice: 'INV-2026-0842',
    vendor: 'Acme Industrial Supply',
    poRef: 'PO-1049 · Maker-Checker Passed',
    poPrice: '$42.00 / unit',
    invPrice: '$42.00 / unit (Adjusted)',
    receiptQty: '120 / 120 accepted',
    note: 'Idempotent QuickBooks Bill created with immutable audit trail.',
  },
];

export function LandingProductDemo() {
  const [activeIdx, setActiveIdx] = useState(1);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const id = setInterval(() => {
      setActiveIdx((prev) => (prev + 1) % STAGES.length);
    }, 3800);
    return () => clearInterval(id);
  }, [paused]);

  const current = STAGES[activeIdx] ?? STAGES[0]!;

  return (
    <aside
      className="demo-card-dark lm-fade-up lm-delay-2"
      aria-label="Interactive 3-Way Match Product Preview"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className="demo-card-top">
        <div className="demo-live-pill">
          <span className="lm-pulse-dot" />
          <span>Live 3-Way Match Engine</span>
        </div>
        <div className="demo-stage-tabs" role="tablist" aria-label="Reconciliation stages">
          {STAGES.map((s, idx) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={idx === activeIdx}
              onClick={() => setActiveIdx(idx)}
              className={`demo-tab ${idx === activeIdx ? 'active' : ''}`}
            >
              <span>{s.step}</span>
              <span>{s.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="demo-card-header">
        <div>
          <strong style={{ fontSize: '1rem', color: '#ffffff' }}>
            {current.invoice} · {current.vendor}
          </strong>
          <div style={{ color: '#a1a1aa', fontSize: '0.82rem', marginTop: 2 }}>
            {current.poRef}
          </div>
        </div>
        <span
          className={`demo-status-pill ${
            current.badgeTone === 'warn'
              ? 'warn'
              : current.badgeTone === 'ok'
                ? 'ok'
                : 'neutral'
          }`}
        >
          {current.badge}
        </span>
      </div>

      <div className="demo-metrics-box">
        <div className="demo-metric-row">
          <span>PO Unit Price</span>
          <strong>{current.poPrice}</strong>
        </div>
        <div className="demo-metric-row">
          <span>Invoice Unit Price</span>
          <strong
            style={{
              color:
                current.badgeTone === 'warn'
                  ? '#fbbf24'
                  : current.badgeTone === 'ok'
                    ? '#34d399'
                    : '#ffffff',
            }}
          >
            {current.invPrice}
          </strong>
        </div>
        <div className="demo-metric-row">
          <span>Goods Receipt (GRN)</span>
          <strong style={{ color: '#34d399' }}>{current.receiptQty}</strong>
        </div>
      </div>

      <p className="demo-note">{current.note}</p>

      <div className="demo-progress-track" aria-hidden="true">
        <div
          key={current.id}
          className="demo-progress-fill"
          style={{ width: `${((activeIdx + 1) / STAGES.length) * 100}%` }}
        />
      </div>
    </aside>
  );
}
