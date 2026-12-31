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
  deltaSummary: string;
  note: string;
}> = [
  {
    id: 'extract',
    step: '01',
    label: 'Grounded',
    badge: 'SHA-256 + EVIDENCE',
    badgeTone: 'neutral',
    invoice: 'INV-2026-0842',
    vendor: 'Acme Industrial Supply',
    poRef: 'PO-1049 · Page 1, Line 2 · $5,202.00',
    poPrice: '$42.00 / unit',
    invPrice: '$43.35 / unit',
    receiptQty: '120 / 120 accepted',
    deltaSummary: 'Boundary verified: 4335n minor units',
    note: 'Every amount, tax rate, and PO token verified against raw PDF boundaries.',
  },
  {
    id: 'exception',
    step: '02',
    label: 'Variance',
    badge: 'PRICE_VARIANCE (+3.2%)',
    badgeTone: 'warn',
    invoice: 'INV-2026-0842',
    vendor: 'Acme Industrial Supply',
    poRef: 'PO-1049 · Policy Tolerance 1.0%',
    poPrice: '$42.00 / unit',
    invPrice: '$43.35 / unit (+$162.00)',
    receiptQty: '120 / 120 accepted',
    deltaSummary: '+135n / unit delta exceeds 100 bps',
    note: 'Exceeds client tolerance. Held in AP Exception Queue — never auto-posted to QBO.',
  },
  {
    id: 'synced',
    step: '03',
    label: 'Synced',
    badge: 'POSTED TO QUICKBOOKS',
    badgeTone: 'ok',
    invoice: 'INV-2026-0842',
    vendor: 'Acme Industrial Supply',
    poRef: 'PO-1049 · Maker-Checker Passed',
    poPrice: '$42.00 / unit',
    invPrice: '$42.00 / unit (Adjusted)',
    receiptQty: '120 / 120 accepted',
    deltaSummary: 'requestid: lm_bill_01J9X4K (idempotent)',
    note: 'Approved QuickBooks Bill created with immutable audit record #4821.',
  },
];

export function LandingProductDemo() {
  const [activeIdx, setActiveIdx] = useState(1);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const id = setInterval(() => {
      setActiveIdx((prev) => (prev + 1) % STAGES.length);
    }, 4000);
    return () => clearInterval(id);
  }, [paused]);

  const current = STAGES[activeIdx] ?? STAGES[0]!;

  return (
    <aside
      className="demo-card-dark lm-hero-rise lm-delay-2"
      aria-label="Interactive 3-Way Match Control Plane Preview"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className="demo-window-chrome">
        <div className="demo-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <div className="demo-live-pill mono">
          <span className="lm-pulse-dot" />
          <span>reconcile.engine · live</span>
        </div>
        <span className="mono" style={{ fontSize: '0.72rem', color: '#71717a' }}>
          BigInt v3
        </span>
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
            <span className="mono">{s.step}</span>
            <span>{s.label}</span>
          </button>
        ))}
      </div>

      <div key={current.id} className="lm-stage-swap">
        <div className="demo-card-header">
          <div>
            <strong style={{ fontSize: '1.02rem', color: '#ffffff', letterSpacing: '-0.015em' }}>
              {current.invoice} · {current.vendor}
            </strong>
            <div className="mono" style={{ color: '#94a3b8', fontSize: '0.76rem', marginTop: 3 }}>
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
            <span>Purchase Order Unit Price</span>
            <strong className="mono">{current.poPrice}</strong>
          </div>
          <div className="demo-metric-row">
            <span>Extracted Invoice Price</span>
            <strong
              className="mono"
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
            <strong className="mono" style={{ color: '#34d399' }}>
              {current.receiptQty}
            </strong>
          </div>
          <div className="demo-metric-divider" />
          <div className="demo-metric-row">
            <span>Deterministic Check</span>
            <span className="mono" style={{ color: '#a5b4fc', fontSize: '0.78rem' }}>
              {current.deltaSummary}
            </span>
          </div>
        </div>

        <p className="demo-note">{current.note}</p>
      </div>

      <div className="demo-progress-track" aria-hidden="true">
        <div
          className="demo-progress-fill"
          style={{ width: `${((activeIdx + 1) / STAGES.length) * 100}%` }}
        />
      </div>
    </aside>
  );
}
