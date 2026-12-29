import Link from 'next/link';
import { BackendWarmup } from '../components/BackendWarmup';

const jsonLd = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'LedgerMatch',
  applicationCategory: 'BusinessApplication',
  operatingSystem: 'Web',
  description:
    'AI-assisted AP invoice and purchase-order 3-way reconciliation with a human-in-the-loop exception queue for QuickBooks Online.',
  offers: {
    '@type': 'AggregateOffer',
    priceCurrency: 'USD',
    lowPrice: '49',
    highPrice: '299',
  },
};

export default function LandingPage() {
  return (
    <>
      <BackendWarmup />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      <header className="navbar">
        <div className="container nav-inner">
          <Link href="/" className="brand" aria-label="LedgerMatch Home">
            <span className="brand-mark">LM</span>
            <span>LedgerMatch</span>
          </Link>

          <nav className="nav-links" aria-label="Primary Navigation">
            <a href="#workflow">How It Works</a>
            <a href="#why-switch">Why Switch</a>
            <a href="#security">Security & RLS</a>
            <a href="#pricing">Pricing</a>
            <a href="#faq">FAQ</a>
          </nav>

          <div className="nav-actions">
            <Link href="/login" className="btn btn-ghost">
              Sign In
            </Link>
            <Link href="/signup" className="btn btn-primary">
              Start Free Pilot
            </Link>
          </div>
        </div>
      </header>

      <main>
        {/* HERO */}
        <section className="hero">
          <div className="container hero-grid">
            <div>
              <span className="badge">Deterministic 3-Way AP Reconciliation + HITL</span>
              <h1>Stop Checking Supplier Invoices Against POs in Spreadsheets.</h1>
              <p>
                LedgerMatch sits between supplier PDFs and QuickBooks Online. Every invoice is
                deterministically matched against Purchase Orders and accepted Goods Receipts under
                explicit tolerances—or routed to your Human-in-the-Loop queue with exact PDF line
                evidence.
              </p>
              <div className="hero-cta">
                <Link href="/signup" className="btn btn-primary">
                  Create Firm Workspace
                </Link>
                <a href="#workflow" className="btn btn-secondary">
                  See 3-Way Match Flow
                </a>
              </div>
              <div className="hero-stats">
                <span>✓ Skips T&amp;C boilerplate pages</span>
                <span>✓ SHA-256 duplicate bill protection</span>
                <span>✓ Idempotent QuickBooks Online sync</span>
              </div>
            </div>

            {/* Live Exception Preview Card */}
            <aside className="card card-highlight" aria-label="Live Exception Queue Preview">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 16,
                }}
              >
                <div>
                  <strong style={{ fontSize: '0.95rem' }}>INV-2026-0842 · Acme Supply</strong>
                  <div style={{ color: 'var(--muted)', fontSize: '0.82rem' }}>
                    Matched to PO-1049 · Page 1, Row 2
                  </div>
                </div>
                <span className="badge pill-warn">PRICE_VARIANCE (+3.2%)</span>
              </div>

              <div
                style={{
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                  borderRadius: 10,
                  padding: 14,
                  fontSize: '0.86rem',
                  marginBottom: 14,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ color: 'var(--muted)' }}>PO Unit Price:</span>
                  <strong>$42.00 / unit</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <span style={{ color: 'var(--muted)' }}>Invoice Unit Price:</span>
                  <strong style={{ color: 'var(--warning)' }}>$43.35 / unit</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'var(--muted)' }}>Accepted Receipt Qty:</span>
                  <strong style={{ color: 'var(--accent)' }}>120 / 120 received</strong>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 10 }}>
                <span className="btn btn-secondary" style={{ flex: 1, fontSize: '0.82rem' }}>
                  Hold &amp; Email Vendor
                </span>
                <span className="btn btn-primary" style={{ flex: 1, fontSize: '0.82rem' }}>
                  Approve + Sync QBO
                </span>
              </div>
            </aside>
          </div>
        </section>

        {/* WHY BOOKKEEPERS SWITCH */}
        <section id="why-switch" className="section">
          <div className="container">
            <div className="section-header">
              <h2>OCR Alone Doesn&apos;t Reconcile Accounts Payable</h2>
              <p>
                Generic parsers extract text and stop. Bookkeepers still spend hours catching
                partial deliveries, duplicate bills, and unapproved price hikes.
              </p>
            </div>

            <div className="grid-3">
              <article className="card">
                <div className="card-icon">01</div>
                <h3>No Wasted Page Credits</h3>
                <p>
                  Pre-LLM page classification skips boilerplate Terms &amp; Conditions pages
                  safely, keeping every skipped page inspectable and 1-click reversible.
                </p>
              </article>

              <article className="card">
                <div className="card-icon">02</div>
                <h3>True 3-Way Match (PO + GRN)</h3>
                <p>
                  Tracks cumulative received vs. billed quantities across partial shipments and
                  multiple POs. No receipt evidence? Marked <code>WAITING_FOR_RECEIPT</code>—never a
                  false pass.
                </p>
              </article>

              <article className="card">
                <div className="card-icon">03</div>
                <h3>Zero Duplicate QBO Bills</h3>
                <p>
                  Two-stage duplicate guard (exact SHA-256 + canonical vendor/number/date/total
                  fingerprint) plus Intuit <code>requestid</code> idempotency on bill creation.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* HOW IT WORKS */}
        <section id="workflow" className="section" style={{ background: 'rgba(18, 24, 38, 0.5)' }}>
          <div className="container">
            <div className="section-header">
              <h2>Built for Daily AP Operations</h2>
              <p>
                AI acts strictly as an extraction assistant. Deterministic TypeScript code owns all
                arithmetic, UOM conversions, tolerances, and QuickBooks write safety.
              </p>
            </div>

            <div className="grid-4">
              <article className="card">
                <h3>1. Per-Client Email Alias</h3>
                <p>
                  Forward supplier PDFs to <code>ap-client@ingest.ledgermatch.app</code> or upload
                  directly. Magic-byte verified &amp; archived in Cloudflare R2.
                </p>
              </article>

              <article className="card">
                <h3>2. Hybrid AI Extraction</h3>
                <p>
                  Digital PDFs parse locally at $0 API cost; scanned pages route to Structured
                  Outputs Vision with bounding-box page evidence.
                </p>
              </article>

              <article className="card">
                <h3>3. Deterministic Match</h3>
                <p>
                  Integer-cents math checks <code>Subtotal + Tax == Total</code>, verifies UOM,
                  and compares line prices against open POs &amp; receipts.
                </p>
              </article>

              <article className="card">
                <h3>4. HITL &amp; QBO Sync</h3>
                <p>
                  Reviewers resolve exceptions in a split-screen PDF workspace with optimistic
                  locking and sync approved bills safely to QuickBooks Online.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* SECURITY & ARCHITECTURE */}
        <section id="security" className="section">
          <div className="container">
            <div className="section-header">
              <h2>Enterprise-Grade Accounting Controls</h2>
              <p>
                Engineered for multi-client bookkeeping firms where tenant isolation and auditability
                are non-negotiable.
              </p>
            </div>

            <div className="grid-2">
              <article className="card">
                <h3>PostgreSQL 16 Row-Level Security (RLS)</h3>
                <p>
                  <code>FORCE ROW LEVEL SECURITY</code> on every tenant table plus{' '}
                  <code>RESTRICTIVE</code> per-user client-scope policies ensure a bookkeeper
                  assigned to Client A can never access Client B.
                </p>
              </article>

              <article className="card">
                <h3>Immutable Append-Only Audit Chain</h3>
                <p>
                  Every extraction, inline edit, tolerance override, and QBO sync creates a
                  hash-chained audit log with actor, reason, and before/after diff.
                </p>
              </article>

              <article className="card">
                <h3>AES-256-GCM OAuth Token Vault</h3>
                <p>
                  QuickBooks Online tokens are encrypted with random 96-bit nonces and serialized
                  atomic token refresh so concurrent workers never break your connection.
                </p>
              </article>

              <article className="card">
                <h3>No Autonomous AI Approvals</h3>
                <p>
                  AI cannot invent a PO, alter invoice totals, or post to QuickBooks. Every bill
                  requires policy verification and human sign-off.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* PRICING */}
        <section id="pricing" className="section" style={{ background: 'rgba(18, 24, 38, 0.5)' }}>
          <div className="container">
            <div className="section-header">
              <h2>Simple, Transparent Pricing</h2>
              <p>Start with a free 25-document pilot. No credit expiry traps.</p>
            </div>

            <div className="grid-3">
              <article className="card">
                <h3>Starter</h3>
                <div style={{ fontSize: '2rem', fontWeight: 800, margin: '10px 0' }}>
                  $49<span style={{ fontSize: '0.95rem', color: 'var(--muted)' }}>/mo</span>
                </div>
                <p style={{ marginBottom: 18 }}>
                  Up to 5 QuickBooks client entities, 100 documents/mo, 5 team seats, full HITL
                  exception queue.
                </p>
                <Link href="/signup" className="btn btn-secondary" style={{ width: '100%' }}>
                  Start 25-Doc Free Pilot
                </Link>
              </article>

              <article className="card card-highlight">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <h3>Pro</h3>
                  <span className="badge pill-ok">Most Popular</span>
                </div>
                <div style={{ fontSize: '2rem', fontWeight: 800, margin: '10px 0' }}>
                  $129<span style={{ fontSize: '0.95rem', color: 'var(--muted)' }}>/mo</span>
                </div>
                <p style={{ marginBottom: 18 }}>
                  Up to 25 client QBO workspaces, 1,000 documents/mo, 20 seats, maker-checker 2FA &amp;
                  custom tolerance policies.
                </p>
                <Link href="/signup" className="btn btn-primary" style={{ width: '100%' }}>
                  Create Firm Workspace
                </Link>
              </article>

              <article className="card">
                <h3>Enterprise</h3>
                <div style={{ fontSize: '2rem', fontWeight: 800, margin: '10px 0' }}>
                  $299<span style={{ fontSize: '0.95rem', color: 'var(--muted)' }}>/mo</span>
                </div>
                <p style={{ marginBottom: 18 }}>
                  Up to 500 client entities, 10,000 documents/mo, 200 seats, role-based client
                  scoping &amp; CSV/audit exports.
                </p>
                <Link href="/signup" className="btn btn-secondary" style={{ width: '100%' }}>
                  Get Started
                </Link>
              </article>
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="section">
          <div className="container">
            <div className="section-header">
              <h2>Frequently Asked Questions</h2>
            </div>
            <div className="grid-2">
              <article className="card">
                <h3>Does AI automatically post bills to QuickBooks?</h3>
                <p>
                  No. AI only extracts structured line items with page evidence. Deterministic code
                  runs 3-way PO/receipt checks, and a human reviewer approves before QBO sync.
                </p>
              </article>
              <article className="card">
                <h3>How do you prevent duplicate QuickBooks bills?</h3>
                <p>
                  We check exact file SHA-256 hashes, canonical vendor + invoice number + date +
                  total fingerprints, and Intuit&apos;s idempotent <code>requestid</code> on every
                  bill write.
                </p>
              </article>
            </div>
          </div>
        </section>
      </main>

      <footer className="footer">
        <div
          className="container"
          style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16 }}
        >
          <span>© 2026 LedgerMatch. Built with Clean Architecture (Node.js + TypeScript + PostgreSQL 16).</span>
          <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap' }}>
            <Link href="/terms">Terms</Link>
            <Link href="/privacy">Privacy</Link>
            <Link href="/refund-policy">Refund Policy</Link>
            <Link href="/contact">Contact</Link>
            <Link href="/login">Sign In</Link>
            <Link href="/signup">Sign Up</Link>
          </div>
        </div>
      </footer>
    </>
  );
}
