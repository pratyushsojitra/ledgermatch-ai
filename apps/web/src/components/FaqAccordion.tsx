'use client';

import { useState } from 'react';

const FAQ_ITEMS = [
  {
    q: 'What does LedgerMatch AI actually do?',
    a: 'LedgerMatch AI sits between supplier PDFs and QuickBooks Online. It extracts invoice lines with page-level evidence, executes deterministic 3-way matching against Purchase Orders and Goods Receipts (GRNs), flags price/quantity/tax discrepancies, and lets bookkeepers approve clean bills into QuickBooks.',
  },
  {
    q: 'Does AI automatically post bills to QuickBooks Online?',
    a: 'Never. AI only extracts structured line items with source evidence. Deterministic integer-minor-unit code runs every 3-way PO and receipt validation, and a human reviewer must approve before syncing to QuickBooks.',
  },
  {
    q: 'How does LedgerMatch prevent duplicate bills and over-billing?',
    a: 'Every upload is checked for exact SHA-256 file hashes, canonical vendor/invoice/date/total fingerprints, cumulative PO billed quantities locked in PostgreSQL transactions, and Intuit requestid idempotency.',
  },
  {
    q: 'How is multi-client financial data isolated?',
    a: 'Every database table enforces PostgreSQL 16 FORCE ROW LEVEL SECURITY with strict tenant and client-scope policies, AES-256-GCM encrypted OAuth tokens, and an immutable append-only audit log.',
  },
  {
    q: 'Can we test it before connecting QuickBooks?',
    a: 'Yes. Every workspace starts with a 25-document free pilot and a 1-click live demo dataset pre-loaded with Purchase Orders, Goods Receipts, and an exception invoice.',
  },
];

export function FaqAccordion() {
  const [openIdx, setOpenIdx] = useState<number | null>(0);

  return (
    <div className="faq-list">
      {FAQ_ITEMS.map((item, idx) => {
        const isOpen = openIdx === idx;
        return (
          <div key={item.q} className={`faq-item ${isOpen ? 'open' : ''}`}>
            <button
              type="button"
              className="faq-trigger"
              aria-expanded={isOpen}
              onClick={() => setOpenIdx(isOpen ? null : idx)}
            >
              <span>{item.q}</span>
              <span className="faq-plus" aria-hidden="true">
                {isOpen ? '−' : '+'}
              </span>
            </button>
            <div className="faq-panel">
              <div className="faq-panel-inner">
                <p>{item.a}</p>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
