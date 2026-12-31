'use client';

import { useEffect, useRef, useState } from 'react';
import { SplitTextReveal, TypewriterText } from './SplitTextReveal';

interface WalkthroughStage {
  num: string;
  title: string;
  summary: string;
  windowTitle: string;
  pillText: string;
  pillTone: 'blue' | 'green' | 'amber';
  codeLines: Array<{ label: string; value: string; accent?: string }>;
  footerMsg: string;
}

const STAGES: WalkthroughStage[] = [
  {
    num: '01',
    title: 'Ingest PDF or forward client email alias',
    summary:
      'Every client receives a dedicated email alias (e.g. ap-acme@ingest.ledgermatch.app). Exact SHA-256 file hashes and canonical vendor fingerprints block duplicate invoices before any LLM runs.',
    windowTitle: 'ingest.pipeline.ts · Step 01',
    pillText: 'SHA-256 UNIQUE · $0 LLM',
    pillTone: 'blue',
    codeLines: [
      { label: 'inbound_alias', value: 'ap-acme@ingest.ledgermatch.app', accent: '#60a5fa' },
      { label: 'file_sha256', value: '9f84b2c1...77e0 (verified unique)', accent: '#34d399' },
      { label: 'doc_fingerprint', value: 'acme::INV-0842::2026-04-12::520200n' },
      { label: 'tenant_rls', value: 'PostgreSQL 16 FORCE RLS scoped', accent: '#34d399' },
    ],
    footerMsg: 'Duplicate uploads rejected deterministically at ingestion.',
  },
  {
    num: '02',
    title: 'Ground AI numbers & quarantine prompt injections',
    summary:
      'Digital PDFs extract deterministically first. Untrusted PDF/OCR text runs behind strict separation and fail-closed injection guards, while exact numeric boundary checks verify $48.00 never matches $48,000.',
    windowTitle: 'grounding.verifier.ts · Step 02',
    pillText: '100% BOUNDARY MATCHED',
    pillTone: 'green',
    codeLines: [
      { label: 'total_minor', value: '520200n ($5,202.00 USD)', accent: '#34d399' },
      { label: 'boundary_rule', value: '$48.00 ≠ $48,000 strict token check', accent: '#60a5fa' },
      { label: 'injection_guard', value: '0 hostile payloads (fail-closed)', accent: '#34d399' },
      { label: 'pdf_evidence', value: 'Page 1 · Exact snippet anchored' },
    ],
    footerMsg: 'Hallucinated or manipulated fields trigger manual review immediately.',
  },
  {
    num: '03',
    title: 'Run zero-float BigInt 3-way PO + GRN match',
    summary:
      'Validates Subtotal + Tax + Shipping - Discount === Total in exact integer minor units. Locks Purchase Order rows in Postgres transactions against concurrent over-billing.',
    windowTitle: 'reconcile.engine.ts · Step 03',
    pillText: 'PRICE_VARIANCE (+3.2%)',
    pillTone: 'amber',
    codeLines: [
      { label: 'po_row_lock', value: 'SELECT ... FROM purchase_orders FOR UPDATE', accent: '#60a5fa' },
      { label: 'po_unit_minor', value: '4200n ($42.00 / ea)' },
      { label: 'inv_unit_minor', value: '4335n ($43.35 / ea) [+135n]', accent: '#fbbf24' },
      { label: 'grn_received', value: '120 / 120 units accepted', accent: '#34d399' },
    ],
    footerMsg: 'Variance +135n/unit exceeds 100 bps client policy — held for review.',
  },
  {
    num: '04',
    title: 'Maker-checker approval & idempotent QBO sync',
    summary:
      'Reviewers inspect PDF line evidence side by side, confirm two-person TOTP approval policies, and post approved Bills to QuickBooks Online using Intuit requestid idempotency.',
    windowTitle: 'qbo.sync.worker.ts · Step 04',
    pillText: 'SYNCED TO QUICKBOOKS',
    pillTone: 'green',
    codeLines: [
      { label: 'maker_checker', value: 'TOTP 2FA verified · @sarah.cpa', accent: '#34d399' },
      { label: 'oauth_vault', value: 'AES-256-GCM 96-bit nonce decrypted', accent: '#60a5fa' },
      { label: 'intuit_req_id', value: 'lm_bill_01J9X4K_sync (idempotent)' },
      { label: 'audit_record', value: 'Immutable ledger event #4821 written', accent: '#34d399' },
    ],
    footerMsg: 'Worker retries and network drops never duplicate QuickBooks bills.',
  },
];

/**
 * Coframe-inspired sticky walkthrough section:
 * Atmospheric dark backdrop + left scroll-synced progress rail + right sticky morphing inspector.
 */
export function CoframeStickyWalkthrough() {
  const [activeIdx, setActiveIdx] = useState(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const raw = entry.target.getAttribute('data-cf-idx');
            if (raw !== null) {
              const num = Number(raw);
              if (!Number.isNaN(num)) setActiveIdx(num);
            }
          }
        }
      },
      { rootMargin: '-34% 0px -46% 0px', threshold: 0.1 },
    );

    for (const el of itemRefs.current) {
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);

  const current = STAGES[activeIdx] ?? STAGES[0]!;
  const progressPct = ((activeIdx + 1) / STAGES.length) * 100;

  return (
    <section id="workflow" className="cf-walkthrough-section">
      <div className="container">
        <div className="cf-header">
          <div className="bb-eyebrow mono" style={{ color: '#94a3b8' }}>
            <span className="bb-chev">&lt;</span>
            <TypewriterText text="SCROLL PIPELINE · FROM PDF TO QUICKBOOKS" />
            <span className="bb-chev">&gt;</span>
          </div>
          <SplitTextReveal
            as="h2"
            text="Four deterministic gates between supplier PDFs and your general ledger."
            highlightWords={['deterministic', 'general', 'ledger']}
            className="cf-h2"
          />
        </div>

        <div className="cf-grid">
          <div className="cf-rail-col">
            <div className="cf-progress-rail" aria-hidden="true">
              <div className="cf-progress-bar" style={{ height: `${progressPct}%` }} />
            </div>
            <div className="cf-steps">
              {STAGES.map((st, idx) => {
                const isActive = idx === activeIdx;
                return (
                  <button
                    key={st.num}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    data-cf-idx={idx}
                    type="button"
                    onClick={() => setActiveIdx(idx)}
                    className={`cf-step-item ${isActive ? 'active' : ''}`}
                  >
                    <span className="mono cf-step-num">{st.num}</span>
                    <div>
                      <h3>{st.title}</h3>
                      <p>{st.summary}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="cf-sticky-col">
            <div className="cf-atmosphere-frame">
              <div className="cf-halftone-bg" aria-hidden="true" />
              <div className="cf-browser-window">
                <div className="cf-browser-top">
                  <div className="demo-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </div>
                  <span className="mono" style={{ fontSize: '0.73rem', color: '#94a3b8' }}>
                    {current.windowTitle}
                  </span>
                  <span className={`cf-pill cf-pill-${current.pillTone} mono`}>
                    {current.pillText}
                  </span>
                </div>

                <div key={current.num} className="cf-browser-body lm-stage-swap">
                  <div className="cf-code-grid mono">
                    {current.codeLines.map((line) => (
                      <div key={line.label} className="cf-code-row">
                        <span className="cf-code-key">{line.label}:</span>
                        <span
                          className="cf-code-val"
                          style={{ color: line.accent ?? '#e2e8f0' }}
                        >
                          {line.value}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="cf-browser-foot">
                    <span className="lm-pulse-dot" />
                    <span>{current.footerMsg}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
