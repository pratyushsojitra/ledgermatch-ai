'use client';

import { useEffect, useRef, useState } from 'react';

interface PipelineStep {
  num: string;
  tag: string;
  title: string;
  description: string;
  terminalTitle: string;
  statusLabel: string;
  statusTone: 'neutral' | 'indigo' | 'warn' | 'ok';
  codeLines: Array<{ key: string; value: string; tone?: 'ok' | 'warn' | 'indigo' | 'muted' }>;
  footerNote: string;
}

const PIPELINE_STEPS: PipelineStep[] = [
  {
    num: '01',
    tag: 'INGESTION',
    title: 'Ingest PDFs or Client Email Aliases',
    description:
      'Upload vendor bills directly or route suppliers to dedicated per-client ingestion aliases like ap-acme@ingest.ledgermatch.app. Exact SHA-256 and canonical vendor/date/total hashes stop duplicates at the door.',
    terminalTitle: 'ingest.pipeline.ts · Step 01',
    statusLabel: 'SHA-256 VERIFIED',
    statusTone: 'indigo',
    codeLines: [
      { key: 'alias', value: 'ap-acme@ingest.ledgermatch.app', tone: 'indigo' },
      { key: 'sha256', value: '9f84b2c1...77e0 (unique)', tone: 'ok' },
      { key: 'fingerprint', value: 'acme_industrial::INV-0842::520200', tone: 'muted' },
      { key: 'tenant_rls', value: 'FORCE ROW LEVEL SECURITY active', tone: 'ok' },
    ],
    footerNote: 'Duplicate uploads rejected immediately with zero LLM spend.',
  },
  {
    num: '02',
    tag: 'AI GROUNDING',
    title: 'Extract Lines & Block Prompt Injections',
    description:
      'Digital PDFs parse deterministically first while scanned pages route to Vision AI. Boilerplate Terms & Conditions pages are skipped, prompt-injection attempts fail closed into quarantine, and every extracted figure is anchored to page text.',
    terminalTitle: 'grounding.verifier.ts · Step 02',
    statusLabel: '100% BOUNDARY MATCHED',
    statusTone: 'ok',
    codeLines: [
      { key: 'subtotal_minor', value: '504000n ($5,040.00)', tone: 'ok' },
      { key: 'numeric_boundary', value: '$48.00 ≠ $48,000 strict guard', tone: 'ok' },
      { key: 'injection_scan', value: 'clean (fail-closed quarantine)', tone: 'indigo' },
      { key: 'evidence_anchor', value: 'page: 1 · bbox[142, 408]', tone: 'muted' },
    ],
    footerNote: 'Extracted values must match raw document boundaries before reaching AP math.',
  },
  {
    num: '03',
    tag: '3-WAY MATCH',
    title: 'Run Exact BigInt PO + GRN Matching',
    description:
      'Every line item is compared in integer minor units against Purchase Orders and accepted Goods Receipts (GRNs), normalizing UOMs, handling credit notes, and locking PO rows in PostgreSQL transactions against parallel over-billing.',
    terminalTitle: 'reconcile.engine.ts · Step 03',
    statusLabel: 'PRICE_VARIANCE (+3.2%)',
    statusTone: 'warn',
    codeLines: [
      { key: 'po_reference', value: 'PO-1049 · row FOR UPDATE locked', tone: 'indigo' },
      { key: 'po_unit_minor', value: '4200n ($42.00 / ea)', tone: 'muted' },
      { key: 'inv_unit_minor', value: '4335n ($43.35 / ea)', tone: 'warn' },
      { key: 'grn_received', value: '120 / 120 units accepted', tone: 'ok' },
    ],
    footerNote: 'Exceeds client tolerance (1.0%) — held safely in Exception Queue.',
  },
  {
    num: '04',
    tag: 'QBO SYNC',
    title: 'Human Review, 2FA Approval & Intuit Sync',
    description:
      'AI never posts unapproved accounting entries. Bookkeepers inspect PDF evidence side by side, enforce maker-checker TOTP step-up approvals, and write QuickBooks Online Bills with Intuit requestid idempotency.',
    terminalTitle: 'qbo.sync.worker.ts · Step 04',
    statusLabel: 'IDEMPOTENT BILL POSTED',
    statusTone: 'ok',
    codeLines: [
      { key: 'approval', value: 'Maker-Checker TOTP verified', tone: 'ok' },
      { key: 'token_vault', value: 'AES-256-GCM decrypted in-memory', tone: 'indigo' },
      { key: 'intuit_req_id', value: 'lm_bill_01J9X4K_sync', tone: 'muted' },
      { key: 'audit_log', value: 'Immutable ledger event #4821 written', tone: 'ok' },
    ],
    footerNote: 'Retrying failed webhooks or network timeouts never creates duplicate QBO bills.',
  },
];

export function ScrollPipelineSection() {
  const [activeIdx, setActiveIdx] = useState(0);
  const stepRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const idxAttr = entry.target.getAttribute('data-step-idx');
            if (idxAttr !== null) {
              const parsed = Number(idxAttr);
              if (!Number.isNaN(parsed)) {
                setActiveIdx(parsed);
              }
            }
          }
        }
      },
      { rootMargin: '-32% 0px -45% 0px', threshold: 0.1 },
    );

    for (const el of stepRefs.current) {
      if (el) observer.observe(el);
    }

    return () => observer.disconnect();
  }, []);

  const current = PIPELINE_STEPS[activeIdx] ?? PIPELINE_STEPS[0]!;

  return (
    <div className="scroll-pipeline-grid">
      <div className="scroll-steps-col">
        {PIPELINE_STEPS.map((step, idx) => {
          const isActive = idx === activeIdx;
          return (
            <button
              key={step.num}
              ref={(el) => {
                stepRefs.current[idx] = el;
              }}
              data-step-idx={idx}
              type="button"
              onClick={() => setActiveIdx(idx)}
              className={`scroll-step-card ${isActive ? 'active' : ''}`}
            >
              <div className="scroll-step-head">
                <span className="mono step-chip">
                  {step.num} · {step.tag}
                </span>
                <span className={`step-indicator ${isActive ? 'active' : ''}`} aria-hidden="true" />
              </div>
              <h3>{step.title}</h3>
              <p>{step.description}</p>
            </button>
          );
        })}
      </div>

      <div className="scroll-sticky-col">
        <div className="control-plane-card">
          <div className="control-plane-top">
            <div className="demo-dots" aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
            <span className="mono" style={{ fontSize: '0.75rem', color: '#94a3b8' }}>
              {current.terminalTitle}
            </span>
            <span className={`cp-status cp-${current.statusTone}`}>{current.statusLabel}</span>
          </div>

          <div key={current.num} className="control-plane-body lm-stage-swap">
            <div className="cp-step-progress">
              {PIPELINE_STEPS.map((s, idx) => (
                <div
                  key={s.num}
                  className={`cp-prog-seg ${idx <= activeIdx ? 'filled' : ''}`}
                />
              ))}
            </div>

            <div className="cp-code-block mono">
              {current.codeLines.map((line) => (
                <div key={line.key} className="cp-code-line">
                  <span className="cp-key">{line.key}:</span>
                  <span className={`cp-val cp-val-${line.tone ?? 'muted'}`}>{line.value}</span>
                </div>
              ))}
            </div>

            <div className="cp-footer-bar">
              <span className="lm-pulse-dot" />
              <span>{current.footerNote}</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
