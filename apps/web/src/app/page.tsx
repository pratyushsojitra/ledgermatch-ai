import Link from 'next/link';
import { BackendWarmup } from '../components/BackendWarmup';
import { FaqAccordion } from '../components/FaqAccordion';
import {
  ArrowRightIcon,
  BrandMarkSvg,
  CheckIcon,
  CpuIcon,
  DatabaseIcon,
  FileSearchIcon,
  LayersIcon,
  LockIcon,
  ShieldIcon,
} from '../components/Icons';
import { LandingProductDemo } from '../components/LandingProductDemo';
import { ScrollPipelineSection } from '../components/ScrollPipelineSection';
import { ScrollReveal } from '../components/ScrollReveal';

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
            <span className="brand-mark">
              <BrandMarkSvg />
            </span>
            <span>LedgerMatch</span>
          </Link>

          <nav className="nav-links" aria-label="Primary Navigation">
            <a href="#workflow">Pipeline</a>
            <a href="#product">Capabilities</a>
            <a href="#security">Security</a>
            <a href="#pricing">Pricing</a>
            <a href="#faq">FAQ</a>
          </nav>

          <div className="nav-actions">
            <Link href="/login" className="btn btn-ghost">
              Sign In
            </Link>
            <Link href="/signup" className="btn btn-primary">
              <span>Start Free Pilot</span>
              <ArrowRightIcon />
            </Link>
          </div>
        </div>
      </header>

      <main>
        {/* HERO — Bytebase architectural precision + Ventriloc slow cadence */}
        <section className="hero">
          <div className="container hero-grid">
            <div>
              <div className="hero-eyebrow lm-hero-rise">
                <span className="lm-pulse-dot" />
                <span className="mono">AP CONTROL PLANE · ZERO-FLOAT ENGINE</span>
              </div>

              <h1 className="lm-hero-rise lm-delay-1">
                Reconcile supplier invoices against{' '}
                <span className="hero-accent">POs &amp; receipts</span> with deterministic proof.
              </h1>

              <p className="hero-lead lm-hero-rise lm-delay-2">
                LedgerMatch sits cleanly between vendor PDFs and QuickBooks Online. AI extracts line
                items with exact page evidence, while deterministic 3-way math catches price
                variances, over-billing, and duplicate bills before human approval.
              </p>

              <div className="hero-cta lm-hero-rise lm-delay-3">
                <Link href="/signup" className="btn btn-primary btn-lg">
                  <span>Start 25-Doc Free Pilot</span>
                  <ArrowRightIcon />
                </Link>
                <a href="#workflow" className="btn btn-secondary btn-lg">
                  Explore Scroll Pipeline
                </a>
              </div>

              <div className="hero-trust-row lm-hero-rise lm-delay-4">
                <span>
                  <CheckIcon />
                  BigInt minor-unit math
                </span>
                <span>
                  <CheckIcon />
                  SHA-256 duplicate guard
                </span>
                <span>
                  <CheckIcon />
                  PostgreSQL 16 FORCE RLS
                </span>
              </div>
            </div>

            <LandingProductDemo />
          </div>
        </section>

        {/* ARCHITECTURAL SPEC BAR (Bytebase / Datashake crisp divider cells) */}
        <div className="spec-strip">
          <div className="container spec-strip-grid">
            <div className="spec-cell">
              <span className="mono spec-label">FINANCIAL PRECISION</span>
              <strong>Exact BigInt Minor Units</strong>
            </div>
            <div className="spec-cell">
              <span className="mono spec-label">SECURITY GATE</span>
              <strong>Fail-Closed Injection Defense</strong>
            </div>
            <div className="spec-cell">
              <span className="mono spec-label">TENANT ISOLATION</span>
              <strong>PostgreSQL 16 FORCE RLS</strong>
            </div>
            <div className="spec-cell">
              <span className="mono spec-label">LEDGER WRITE</span>
              <strong>Idempotent QuickBooks Sync</strong>
            </div>
          </div>
        </div>

        {/* COFRAME-INSPIRED SCROLL-LINKED PIPELINE */}
        <section id="workflow" className="section section-dark">
          <div className="container">
            <ScrollReveal className="section-header">
              <span className="section-tag mono">HOW IT WORKS · SCROLL PIPELINE</span>
              <h2>From supplier inbox to QuickBooks in four verifiable stages.</h2>
              <p>
                Scroll through each stage to inspect how LedgerMatch grounds extractions, blocks
                hostile PDFs, locks Purchase Order quantities, and posts idempotent QBO bills.
              </p>
            </ScrollReveal>

            <ScrollPipelineSection />
          </div>
        </section>

        {/* DATASHAKE-INSPIRED ARCHITECTURAL BENTO CAPABILITIES */}
        <section id="product" className="section">
          <div className="container">
            <ScrollReveal className="section-header">
              <span className="section-tag mono">CORE ENGINE</span>
              <h2>OCR reads text. LedgerMatch protects your payables.</h2>
              <p>
                Bookkeeping firms and AP teams waste hours cross-checking PDFs, spreadsheets, and
                goods receipts. Automate verification and surface only real exceptions.
              </p>
            </ScrollReveal>

            <div className="bento-grid">
              <ScrollReveal delayMs={0}>
                <article className="bento-card">
                  <div className="bento-icon">
                    <FileSearchIcon />
                  </div>
                  <span className="mono bento-meta">01 · EVIDENCE GROUNDED</span>
                  <h3>Strict Numeric Boundary Extraction</h3>
                  <p>
                    Digital PDFs parse at zero model cost while scans run through Vision AI.
                    Boundary validation guarantees <code>$48.00</code> never falsely matches{' '}
                    <code>$48,000</code>, pinning every number to page text.
                  </p>
                </article>
              </ScrollReveal>

              <ScrollReveal delayMs={90}>
                <article className="bento-card">
                  <div className="bento-icon">
                    <LayersIcon />
                  </div>
                  <span className="mono bento-meta">02 · DETERMINISTIC ENGINE</span>
                  <h3>True 3-Way PO + GRN Matching</h3>
                  <p>
                    Reconciles line items against Purchase Orders and accepted Goods Receipts with
                    UOM normalization, credit-note handling, and configurable price/rounding
                    tolerances per client.
                  </p>
                </article>
              </ScrollReveal>

              <ScrollReveal delayMs={180}>
                <article className="bento-card">
                  <div className="bento-icon">
                    <ShieldIcon />
                  </div>
                  <span className="mono bento-meta">03 · FAIL-CLOSED SECURITY</span>
                  <h3>Prompt-Injection Quarantine</h3>
                  <p>
                    Supplier PDFs and OCR payloads are strictly isolated as untrusted input. Detected
                    malicious instructions halt automated extraction immediately and route to manual
                    review.
                  </p>
                </article>
              </ScrollReveal>

              <ScrollReveal delayMs={60}>
                <article className="bento-card">
                  <div className="bento-icon">
                    <CpuIcon />
                  </div>
                  <span className="mono bento-meta">04 · EXACT ARITHMETIC</span>
                  <h3>Zero-Float BigInt Currency Math</h3>
                  <p>
                    All calculations run in exact integer minor units across currency exponents
                    (USD, EUR, JPY, KWD), checking <code>Subtotal + Tax + Shipping - Discount</code>{' '}
                    without floating-point drift.
                  </p>
                </article>
              </ScrollReveal>

              <ScrollReveal delayMs={150}>
                <article className="bento-card">
                  <div className="bento-icon">
                    <DatabaseIcon />
                  </div>
                  <span className="mono bento-meta">05 · CONCURRENCY SAFE</span>
                  <h3>Row-Locked Parallel PO Protection</h3>
                  <p>
                    PostgreSQL <code>FOR UPDATE</code> transactions lock Purchase Order rows during
                    matching so concurrent uploads and worker retries can never double-bill a PO.
                  </p>
                </article>
              </ScrollReveal>

              <ScrollReveal delayMs={240}>
                <article className="bento-card">
                  <div className="bento-icon">
                    <LockIcon />
                  </div>
                  <span className="mono bento-meta">06 · HUMAN IN THE LOOP</span>
                  <h3>Maker-Checker 2FA &amp; QBO Sync</h3>
                  <p>
                    No autonomous AI bill postings. Enforce two-person TOTP approval policies and
                    sync verified bills to QuickBooks Online using Intuit&apos;s idempotent{' '}
                    <code>requestid</code>.
                  </p>
                </article>
              </ScrollReveal>
            </div>
          </div>
        </section>

        {/* ENTERPRISE CONTROLS MATRIX (Structured Bytebase + Datashake contrast grid) */}
        <section id="security" className="section section-muted">
          <div className="container">
            <ScrollReveal className="section-header">
              <span className="section-tag mono">MULTI-CLIENT GOVERNANCE</span>
              <h2>Engineered for strict accounting &amp; audit standards.</h2>
              <p>
                Built so a bookkeeper assigned to Client A can never view Client B, and every
                approval leaves verifiable proof.
              </p>
            </ScrollReveal>

            <div className="grid-2">
              <ScrollReveal delayMs={0}>
                <article className="card">
                  <span className="mono card-eyebrow">DATABASE ISOLATION</span>
                  <h3>PostgreSQL 16 Force Row-Level Security</h3>
                  <p>
                    Every tenant table enforces <code>FORCE ROW LEVEL SECURITY</code> plus{' '}
                    <code>RESTRICTIVE</code> client-scope policies, Argon2id password hashing, and
                    CSRF-protected DB-backed sessions.
                  </p>
                </article>
              </ScrollReveal>

              <ScrollReveal delayMs={100}>
                <article className="card">
                  <span className="mono card-eyebrow">CRYPTOGRAPHIC VAULT</span>
                  <h3>AES-256-GCM Token Vault &amp; TOTP</h3>
                  <p>
                    QuickBooks OAuth tokens are encrypted with per-record 96-bit nonces and atomic
                    refresh locking, plus optional TOTP 2FA step-up verification for bill approvals.
                  </p>
                </article>
              </ScrollReveal>

              <ScrollReveal delayMs={160}>
                <article className="card">
                  <span className="mono card-eyebrow">IDEMPOTENT RELIABILITY</span>
                  <h3>Safe Retries &amp; Duplicate Guards</h3>
                  <p>
                    SHA-256 document hashes, canonical vendor/invoice/date/total fingerprints, and
                    transactional worker leases prevent duplicate extractions or QuickBooks posts.
                  </p>
                </article>
              </ScrollReveal>

              <ScrollReveal delayMs={220}>
                <article className="card">
                  <span className="mono card-eyebrow">COMPLIANCE LOGS</span>
                  <h3>Append-Only Audit Trail</h3>
                  <p>
                    Every AI extraction, human line adjustment, tolerance override, and QuickBooks
                    sync writes an immutable audit log entry with actor, reason, and timestamp.
                  </p>
                </article>
              </ScrollReveal>
            </div>
          </div>
        </section>

        {/* PRICING */}
        <section id="pricing" className="section">
          <div className="container">
            <ScrollReveal className="section-header">
              <span className="section-tag mono">PRICING</span>
              <h2>Simple pricing scaled for bookkeeping firms.</h2>
              <p>Start with a free 25-document pilot. Upgrade only when your team is ready.</p>
            </ScrollReveal>

            <div className="grid-3">
              <ScrollReveal delayMs={0}>
                <article className="card pricing-card">
                  <div>
                    <span className="mono card-eyebrow">STARTER</span>
                    <div className="price-amount">
                      $49<span>/mo</span>
                    </div>
                    <p className="pricing-desc">For boutique firms automating first AP workflows.</p>
                    <ul className="pricing-list">
                      <li>
                        <CheckIcon />
                        <span>Up to 5 QuickBooks client entities</span>
                      </li>
                      <li>
                        <CheckIcon />
                        <span>100 documents / month</span>
                      </li>
                      <li>
                        <CheckIcon />
                        <span>5 team seats &amp; HITL queue</span>
                      </li>
                      <li>
                        <CheckIcon />
                        <span>SHA-256 duplicate protection</span>
                      </li>
                    </ul>
                  </div>
                  <Link href="/signup" className="btn btn-secondary pricing-cta">
                    Start 25-Doc Free Pilot
                  </Link>
                </article>
              </ScrollReveal>

              <ScrollReveal delayMs={100}>
                <article className="card pricing-card card-highlight">
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="mono card-eyebrow" style={{ color: 'var(--indigo)' }}>
                        PRO · POPULAR
                      </span>
                      <span className="badge pill-ok">Recommended</span>
                    </div>
                    <div className="price-amount">
                      $129<span>/mo</span>
                    </div>
                    <p className="pricing-desc">For growing multi-client CAS &amp; AP teams.</p>
                    <ul className="pricing-list">
                      <li>
                        <CheckIcon />
                        <span>Up to 25 client QBO workspaces</span>
                      </li>
                      <li>
                        <CheckIcon />
                        <span>1,000 documents / month</span>
                      </li>
                      <li>
                        <CheckIcon />
                        <span>20 team seats + maker-checker 2FA</span>
                      </li>
                      <li>
                        <CheckIcon />
                        <span>Custom tolerance &amp; UOM policies</span>
                      </li>
                    </ul>
                  </div>
                  <Link href="/signup" className="btn btn-primary pricing-cta">
                    Create Firm Workspace
                  </Link>
                </article>
              </ScrollReveal>

              <ScrollReveal delayMs={200}>
                <article className="card pricing-card">
                  <div>
                    <span className="mono card-eyebrow">ENTERPRISE</span>
                    <div className="price-amount">
                      $299<span>/mo</span>
                    </div>
                    <p className="pricing-desc">For high-volume multi-entity finance controllers.</p>
                    <ul className="pricing-list">
                      <li>
                        <CheckIcon />
                        <span>Up to 500 client entities</span>
                      </li>
                      <li>
                        <CheckIcon />
                        <span>10,000 documents / month</span>
                      </li>
                      <li>
                        <CheckIcon />
                        <span>200 team seats + client scoping</span>
                      </li>
                      <li>
                        <CheckIcon />
                        <span>Full CSV &amp; audit exports</span>
                      </li>
                    </ul>
                  </div>
                  <Link href="/signup" className="btn btn-secondary pricing-cta">
                    Get Started
                  </Link>
                </article>
              </ScrollReveal>
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="section section-muted">
          <div className="container" style={{ maxWidth: 860 }}>
            <ScrollReveal className="section-header">
              <span className="section-tag mono">FAQ</span>
              <h2>Questions finance &amp; engineering teams ask.</h2>
            </ScrollReveal>

            <FaqAccordion />
          </div>
        </section>

        {/* BOTTOM CTA */}
        <section className="section section-dark cta-band">
          <div className="container" style={{ textAlign: 'center', maxWidth: 680 }}>
            <ScrollReveal>
              <span className="section-tag mono">START FREE PILOT</span>
              <h2 style={{ fontSize: 'clamp(1.85rem, 3.2vw, 2.5rem)', letterSpacing: '-0.035em', marginBottom: 14 }}>
                Stop checking supplier PDFs by hand.
              </h2>
              <p style={{ marginBottom: 28, fontSize: '1.05rem' }}>
                Create your isolated firm workspace in 30 seconds and run your first 25 invoices
                with full 3-way PO matching free.
              </p>
              <div style={{ display: 'flex', justifyContent: 'center', gap: 12, flexWrap: 'wrap' }}>
                <Link href="/signup" className="btn btn-light btn-lg">
                  <span>Start 25-Doc Free Pilot</span>
                  <ArrowRightIcon />
                </Link>
                <Link href="/login" className="btn btn-dark-outline btn-lg">
                  Sign In to Workspace
                </Link>
              </div>
            </ScrollReveal>
          </div>
        </section>
      </main>

      <footer className="footer">
        <div
          className="container"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16 }}
        >
          <span className="mono" style={{ fontSize: '0.8rem' }}>
            © {new Date().getFullYear()} LedgerMatch AI · PostgreSQL 16 RLS · BigInt Precision
          </span>
          <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap' }}>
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
