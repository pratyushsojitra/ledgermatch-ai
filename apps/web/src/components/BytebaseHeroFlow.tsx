'use client';

import { useEffect, useState } from 'react';

type HeroScenarioKey = 'variance' | 'clean' | 'duplicate';

interface HeroScenario {
  key: HeroScenarioKey;
  tabLabel: string;
  riskTone: 'warn' | 'ok' | 'danger';
  riskLabel: string;
  lintTag: string;
  aiTag: string;
  invoiceId: string;
  vendor: string;
  poRef: string;
  poMinor: string;
  invMinor: string;
  grnStatus: string;
  actionState: string;
  reviewer: string;
}

const SCENARIOS: HeroScenario[] = [
  {
    key: 'variance',
    tabLabel: 'Price Variance',
    riskTone: 'warn',
    riskLabel: 'moderate risk · +3.2%',
    lintTag: 'BIGINT LINT ✓',
    aiTag: 'BOUNDARY PROOF ✓',
    invoiceId: 'INV-2026-0842',
    vendor: 'Acme Industrial Supply',
    poRef: 'PO-1049 · Tolerance 100 bps',
    poMinor: '4200n ($42.00/ea)',
    invMinor: '4335n ($43.35/ea)',
    grnStatus: '120 / 120 accepted',
    actionState: 'Held in HITL Queue (+$162.00)',
    reviewer: '@sarah.cpa · Pending sign-off',
  },
  {
    key: 'clean',
    tabLabel: 'Clean 3-Way Match',
    riskTone: 'ok',
    riskLabel: 'low risk · 0n delta',
    lintTag: 'BIGINT LINT ✓',
    aiTag: 'BOUNDARY PROOF ✓',
    invoiceId: 'INV-2026-0843',
    vendor: 'Nordic Packaging Corp',
    poRef: 'PO-1052 · Qty & Tax Exact',
    poMinor: '89000n ($890.00)',
    invMinor: '89000n ($890.00)',
    grnStatus: '10 / 10 accepted',
    actionState: 'Synced via Intuit requestid',
    reviewer: '@sarah.cpa · Approved + 2FA',
  },
  {
    key: 'duplicate',
    tabLabel: 'Duplicate Guard',
    riskTone: 'danger',
    riskLabel: 'high risk · blocked',
    lintTag: 'SHA-256 MATCH',
    aiTag: 'QBO SHIELD ✓',
    invoiceId: 'INV-2026-0799',
    vendor: 'Summit Freight LLC',
    poRef: 'PO-1018 · Already Billed',
    poMinor: '245000n ($2,450.00)',
    invMinor: '245000n ($2,450.00)',
    grnStatus: 'Locked by Postgres row lock',
    actionState: 'Blocked duplicate bill creation',
    reviewer: 'Auto-quarantined ($0 LLM cost)',
  },
];

/**
 * Bytebase-inspired right-side framed architectural flow canvas (#f4f6fc + 1px #dbe0ea hairlines)
 * showing Source -> Deterministic Gates -> Interactive 3-Way Review Node.
 */
export function BytebaseHeroFlow() {
  const [activeIdx, setActiveIdx] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => {
      setActiveIdx((prev) => (prev + 1) % SCENARIOS.length);
    }, 4200);
    return () => clearInterval(timer);
  }, [paused]);

  const current = SCENARIOS[activeIdx] ?? SCENARIOS[0]!;

  return (
    <div
      className="bb-hero-canvas lm-hero-rise lm-delay-2"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      aria-label="Interactive LedgerMatch Reconciliation Architecture"
    >
      {/* Top Flow Nodes */}
      <div className="bb-flow-top">
        <div className="bb-flow-node">
          <span className="mono bb-node-kicker">SOURCE</span>
          <strong>PDF / Email Alias</strong>
          <span className="mono bb-node-sub">ap-client@ingest</span>
        </div>

        <div className="bb-flow-connector" aria-hidden="true">
          <svg viewBox="0 0 80 24" className="bb-connector-svg">
            <path d="M2 12 H78" stroke="#2456f5" strokeWidth="1.6" strokeDasharray="4 4" />
            <circle cx="72" cy="12" r="3" fill="#2456f5" />
          </svg>
        </div>

        <div className="bb-gate-stack">
          <span className="bb-lint-pill green mono">{current.lintTag}</span>
          <span className="bb-lint-pill blue mono">{current.aiTag}</span>
        </div>
      </div>

      {/* Interactive Scenario Selector Strip */}
      <div className="bb-scenario-tabs" role="tablist" aria-label="Reconciliation scenarios">
        {SCENARIOS.map((sc, idx) => (
          <button
            key={sc.key}
            type="button"
            role="tab"
            aria-selected={idx === activeIdx}
            className={`bb-sc-tab ${idx === activeIdx ? 'active' : ''}`}
            onClick={() => setActiveIdx(idx)}
          >
            {sc.tabLabel}
          </button>
        ))}
      </div>

      {/* Bytebase-style Review Inspection Box */}
      <div key={current.key} className="bb-review-card lm-stage-swap">
        <div className="bb-review-head">
          <div>
            <div className="bb-review-title">
              <strong>{current.invoiceId}</strong>
              <span className="bb-vendor-sep">·</span>
              <span>{current.vendor}</span>
            </div>
            <div className="mono bb-review-sub">{current.poRef}</div>
          </div>
          <span className={`bb-risk-pill ${current.riskTone}`}>{current.riskLabel}</span>
        </div>

        <div className="bb-math-grid">
          <div className="bb-math-row">
            <span>PO Contract Unit</span>
            <strong className="mono">{current.poMinor}</strong>
          </div>
          <div className="bb-math-row">
            <span>Extracted Invoice</span>
            <strong className={`mono bb-val-${current.riskTone}`}>{current.invMinor}</strong>
          </div>
          <div className="bb-math-row">
            <span>Receipts (GRN)</span>
            <strong className="mono">{current.grnStatus}</strong>
          </div>
        </div>

        <div className="bb-review-foot">
          <span className="bb-reviewer mono">{current.reviewer}</span>
          <span className="bb-outcome">{current.actionState}</span>
        </div>
      </div>
    </div>
  );
}
