import Link from 'next/link';
import { BackendWarmup } from '../components/BackendWarmup';
import { LandingProductDemo } from '../components/LandingProductDemo';

const softwareJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'LedgerMatch AI',
  applicationCategory: 'BusinessApplication',
  operatingSystem: 'Web',
  description:
    'AI-assisted 3-way accounts payable reconciliation platform matching supplier PDF invoices against Purchase Orders and Goods Receipts for QuickBooks Online.',
  offers: {
    '@type': 'AggregateOffer',
    priceCurrency: 'USD',
    lowPrice: '49',
    highPrice: '299',
  },
};

const faqJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: [
    {
      '@type': 'Question',
      name: 'What does LedgerMatch AI actually do?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'LedgerMatch AI sits between supplier PDFs and QuickBooks Online. It extracts invoice lines with page-level evidence, runs deterministic 3-way matching against Purchase Orders and Goods Receipts (GRNs), flags price/quantity/tax discrepancies, and lets bookkeepers approve bills into QuickBooks.',
      },
    },
    {
      '@type': 'Question',
      name: 'Does AI automatically post bills to QuickBooks Online?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'No. AI only extracts structured line items with source evidence. Deterministic integer-minor-unit code runs all 3-way PO and receipt checks, and a human reviewer must approve before syncing to QuickBooks.',
      },
    },
    {
      '@type': 'Question',
      name: 'How does LedgerMatch prevent duplicate bills and over-billing?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'Every upload is checked for exact SHA-256 file hashes, canonical vendor/invoice/date/total fingerprints, cumulative PO billed quantities locked in PostgreSQL transactions, and Intuit requestid idempotency.',
      },
    },
    {
      '@type': 'Question',
      name: 'How is multi-client financial data isolated?',
      acceptedAnswer: {
        '@type': 'Answer',
        text: 'Every database table enforces PostgreSQL 16 FORCE ROW LEVEL SECURITY with strict tenant and client-scope policies, AES-256-GCM encrypted OAuth tokens, and an immutable audit log.',
      },
    },
  ],
};

export default function LandingPage() {
  return (
    <>
      <BackendWarmup />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(softwareJsonLd) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }}
      />

      <header className="navbar">
        <div className="container nav-inner">
          <Link href="/" className="brand" aria-label="LedgerMatch Home">
            <span className="brand-mark">LM</span>
            <span>LedgerMatch</span>
          </Link>

          <nav className="nav-links" aria-label="Primary Navigation">
            <a href="#product">Product</a>
            <a href="#workflow">How It Works</a>
            <a href="#security">Security</a>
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
            <div className="lm-fade-up">
              <span className="badge">
                <span className="lm-pulse-dot" />
                <span>AI Extraction + Deterministic 3-Way AP Matching</span>
              </span>
              <h1>Reconcile Supplier Invoices Against POs &amp; Receipts in Seconds.</h1>
              <p>
                LedgerMatch AI sits between supplier PDFs and QuickBooks Online. Upload or email an
                invoice, let AI extract every line with exact PDF evidence, and let deterministic
                3-way matching catch price variances, over-billing, and duplicate bills before
                human approval.
              </p>
              <div className="hero-cta">
                <Link href="/signup" className="btn btn-primary">
                  Start 25-Doc Free Pilot
                </Link>
                <a href="#workflow" className="btn btn-secondary">
                  See 4-Step Workflow
                </a>
              </div>
              <div className="hero-stats">
                <span>✓ Exact BigInt minor-unit math</span>
                <span>✓ SHA-256 duplicate bill guard</span>
                <span>✓ 1-Click QuickBooks Bill sync</span>
              </div>
            </div>

            <LandingProductDemo />
          </div>
        </section>

        {/* WHAT THE PRODUCT DOES */}
        <section id="product" className="section">
          <div className="container">
            <div className="section-header lm-fade-up">
              <h2>OCR Extracts Text. LedgerMatch Reconciles Payables.</h2>
              <p>
                Bookkeeping firms and AP teams waste hours cross-checking PDFs, spreadsheets, and
                goods receipts. LedgerMatch automates the verification and routes only real
                exceptions to your team.
              </p>
            </div>

            <div className="grid-3">
              <article className="card lm-fade-up lm-delay-1">
                <div className="card-icon">01</div>
                <h3>Grounded PDF &amp; Scan Extraction</h3>
                <p>
                  Digital PDFs parse at zero model cost while scanned pages run through Vision AI.
                  Every extracted total, tax, and PO number is deterministically verified against
                  source text.
                </p>
              </article>

              <article className="card lm-fade-up lm-delay-2">
                <div className="card-icon">02</div>
                <h3>True 3-Way PO + GRN Match</h3>
                <p>
                  Compares invoice lines against Purchase Orders and accepted Goods Receipts (GRNs)
                  with UOM normalization, credit-note handling, and per-client price tolerances.
                </p>
              </article>

              <article className="card lm-fade-up lm-delay-3">
                <div className="card-icon">03</div>
                <h3>Human-in-the-Loop QBO Sync</h3>
                <p>
                  No autonomous AI postings. Reviewers inspect side-by-side PDF evidence, enforce
                  maker-checker 2FA rules, and sync approved bills to QuickBooks idempotently.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* DARK CONTRAST WORKFLOW (Drime-style dark section) */}
        <section id="workflow" className="section section-dark">
          <div className="container">
            <div className="section-header">
              <h2>How It Works: From Inbox to QuickBooks in 4 Steps</h2>
              <p>
                A clean, auditable pipeline built so your team always knows why an invoice passed or
                why it was held.
              </p>
            </div>

            <div className="grid-4">
              <article className="card-dark">
                <span className="demo-status-pill ok" style={{ marginBottom: 14, display: 'inline-block' }}>
                  Step 1
                </span>
                <h3 style={{ marginBottom: 8 }}>Ingest PDF or Email</h3>
                <p style={{ fontSize: '0.92rem' }}>
                  Upload PDFs directly or forward supplier bills to each client&apos;s dedicated
                  inbound alias like <code>ap-client@ingest.ledgermatch.app</code>.
                </p>
              </article>

              <article className="card-dark">
                <span className="demo-status-pill neutral" style={{ marginBottom: 14, display: 'inline-block' }}>
                  Step 2
                </span>
                <h3 style={{ marginBottom: 8 }}>Extract &amp; Ground</h3>
                <p style={{ fontSize: '0.92rem' }}>
                  Skips boilerplate Terms pages, blocks prompt-injection attempts fail-closed, and
                  captures page + snippet evidence for every line.
                </p>
              </article>

              <article className="card-dark">
                <span className="demo-status-pill warn" style={{ marginBottom: 14, display: 'inline-block' }}>
                  Step 3
                </span>
                <h3 style={{ marginBottom: 8 }}>3-Way Match Engine</h3>
                <p style={{ fontSize: '0.92rem' }}>
                  Checks <code>Subtotal + Tax + Shipping - Discount == Total</code> in exact minor
                  units and locks PO rows to prevent parallel over-billing.
                </p>
              </article>

              <article className="card-dark">
                <span className="demo-status-pill ok" style={{ marginBottom: 14, display: 'inline-block' }}>
                  Step 4
                </span>
                <h3 style={{ marginBottom: 8 }}>Review &amp; Sync QBO</h3>
                <p style={{ fontSize: '0.92rem' }}>
                  Approve clean matches in one click, resolve price/qty exceptions inline, and sync
                  bills to QuickBooks Online with Intuit idempotency.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* SECURITY & ARCHITECTURE */}
        <section id="security" className="section">
          <div className="container">
            <div className="section-header">
              <h2>Enterprise Controls Built for Multi-Client Firms</h2>
              <p>
                Engineered so a bookkeeper on Client A can never see Client B, and every financial
                decision is provable.
              </p>
            </div>

            <div className="grid-2">
              <article className="card">
                <h3>PostgreSQL 16 Force Row-Level Security</h3>
                <p>
                  Every tenant table enforces <code>FORCE ROW LEVEL SECURITY</code> plus{' '}
                  <code>RESTRICTIVE</code> client-scope policies, Argon2id password hashing, and
                  CSRF-protected DB-backed sessions.
                </p>
              </article>

              <article className="card">
                <h3>Zero-Float Financial Arithmetic</h3>
                <p>
                  All money and currency exponents (USD, JPY, KWD, EUR) run in exact{' '}
                  <code>BigInt</code> minor units—never JavaScript floating-point numbers.
                </p>
              </article>

              <article className="card">
                <h3>AES-256-GCM Token Vault &amp; TOTP</h3>
                <p>
                  QuickBooks OAuth tokens are encrypted with per-record 96-bit nonces and atomic
                  refresh locking, plus optional TOTP 2FA step-up for approvals.
                </p>
              </article>

              <article className="card">
                <h3>Append-Only Audit Trail</h3>
                <p>
                  Every extraction, line edit, tolerance override, and QuickBooks sync writes an
                  immutable audit record with actor, timestamp, and before/after diff.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* PRICING */}
        <section id="pricing" className="section section-muted">
          <div className="container">
            <div className="section-header">
              <h2>Simple, Transparent Pricing</h2>
              <p>Start with a free 25-document pilot. Upgrade only when your team is ready.</p>
            </div>

            <div className="grid-3">
              <article className="card">
                <h3>Starter</h3>
                <div style={{ fontSize: '2.1rem', fontWeight: 800, margin: '10px 0' }}>
                  $49<span style={{ fontSize: '0.95rem', color: 'var(--muted)' }}>/mo</span>
                </div>
                <p style={{ marginBottom: 20 }}>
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
                <div style={{ fontSize: '2.1rem', fontWeight: 800, margin: '10px 0' }}>
                  $129<span style={{ fontSize: '0.95rem', color: 'var(--muted)' }}>/mo</span>
                </div>
                <p style={{ marginBottom: 20 }}>
                  Up to 25 client QBO workspaces, 1,000 documents/mo, 20 seats, maker-checker 2FA
                  &amp; custom tolerance policies.
                </p>
                <Link href="/signup" className="btn btn-primary" style={{ width: '100%' }}>
                  Create Firm Workspace
                </Link>
              </article>

              <article className="card">
                <h3>Enterprise</h3>
                <div style={{ fontSize: '2.1rem', fontWeight: 800, margin: '10px 0' }}>
                  $299<span style={{ fontSize: '0.95rem', color: 'var(--muted)' }}>/mo</span>
                </div>
                <p style={{ marginBottom: 20 }}>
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
              <p>Everything finance &amp; bookkeeping teams ask before switching from manual checks.</p>
            </div>
            <div className="grid-2">
              <article className="card">
                <h3>What does LedgerMatch AI actually do?</h3>
                <p>
                  It automates 3-way AP invoice matching: extracting supplier PDF invoices, checking
                  them against Purchase Orders and Goods Receipts, flagging variances, and syncing
                  approved bills to QuickBooks Online.
                </p>
              </article>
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
              <article className="card">
                <h3>Can we test it before connecting QuickBooks?</h3>
                <p>
                  Yes. Every workspace starts with a 25-document free pilot and a 1-click live demo
                  dataset with sample POs, receipts, and an exception invoice.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* BOTTOM CTA */}
        <section className="section section-dark" style={{ padding: '64px 0' }}>
          <div className="container" style={{ textAlign: 'center', maxWidth: 680 }}>
            <h2 style={{ fontSize: 'clamp(1.7rem, 3vw, 2.25rem)', letterSpacing: '-0.03em', marginBottom: 12 }}>
              Ready to Automate 3-Way AP Matching?
            </h2>
            <p style={{ marginBottom: 24 }}>
              Create your isolated firm workspace in 30 seconds and run your first 25 invoices free.
            </p>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 12, flexWrap: 'wrap' }}>
              <Link href="/signup" className="btn btn-light">
                Start Free Pilot
              </Link>
              <Link href="/login" className="btn btn-secondary" style={{ background: 'transparent', color: '#ffffff', borderColor: '#3f3f46' }}>
                Sign In to Workspace
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="footer">
        <div
          className="container"
          style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16 }}
        >
          <span>© 2026 LedgerMatch AI. Clean Architecture · PostgreSQL 16 RLS · BigInt Precision.</span>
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
