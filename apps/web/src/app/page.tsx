import Link from 'next/link';
import { BackendWarmup } from '../components/BackendWarmup';
import { BytebaseHeroFlow } from '../components/BytebaseHeroFlow';
import { CoframeStickyWalkthrough } from '../components/CoframeStickyWalkthrough';
import { DatashakeProblemSection } from '../components/DatashakeProblemSection';
import { FaqAccordion } from '../components/FaqAccordion';
import { FloatingGlassNav } from '../components/FloatingGlassNav';
import { ArrowRightIcon, CheckIcon } from '../components/Icons';
import { SplitTextReveal, TypewriterText } from '../components/SplitTextReveal';
import { VentrilocStackingFeatures } from '../components/VentrilocStackingFeatures';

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

      <FloatingGlassNav />

      <main>
        {/* 1. BYTEBASE ARCHITECTURAL HERO + VENTRILOC SLOW WORD REVEAL */}
        <section className="hero">
          <div className="container hero-grid">
            <div className="hero-left">
              <div className="bb-announcement mono lm-hero-rise">
                <span className="lm-pulse-dot" />
                <span>3-WAY AP CONTROL PLANE · ZERO-FLOAT ENGINE</span>
              </div>

              <SplitTextReveal
                as="h1"
                text="Reconcile supplier invoices against POs & receipts with proof."
                highlightWords={['POs', 'receipts', 'proof']}
                className="bb-h1"
                staggerMs={85}
                baseDelayMs={100}
                immediate
              />

              <p className="hero-lead lm-hero-rise lm-delay-2">
                LedgerMatch sits cleanly between supplier PDFs and QuickBooks Online. AI extracts line
                items with exact page evidence, while deterministic BigInt 3-way matching catches price
                variances, over-billing, and duplicate bills before human approval.
              </p>

              <div className="hero-cta lm-hero-rise lm-delay-3">
                <Link href="/signup" className="btn btn-weave-primary btn-lg">
                  <span>Start 25-Doc Free Pilot</span>
                  <ArrowRightIcon />
                </Link>
                <Link href="/login" className="btn btn-weave-outline btn-lg">
                  Open Interactive Demo
                </Link>
              </div>

              <div className="hero-trust-row lm-hero-rise lm-delay-4">
                <span>
                  <CheckIcon />
                  Exact BigInt minor units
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

              {/* Bytebase subtle pixel geometric mosaic motif */}
              <div className="bb-pixel-mosaic" aria-hidden="true">
                <span className="px-blue" />
                <span className="px-green" />
                <span className="px-orange" />
                <span className="px-slate" />
              </div>
            </div>

            <BytebaseHeroFlow />
          </div>
        </section>

        {/* 2. DATASHAKE EXPOSED GRID PROBLEM -> SOLUTION + METRICS */}
        <DatashakeProblemSection />

        {/* 3. COFRAME SCROLL-SYNCED STICKY WALKTHROUGH */}
        <CoframeStickyWalkthrough />

        {/* 4. VENTRILOC STICKY STACKING ARCHITECTURE CARDS + EMBEDDED WIDGETS */}
        <VentrilocStackingFeatures />

        {/* 5. MULTI-CLIENT GOVERNANCE MATRIX */}
        <section id="security" className="section section-muted">
          <div className="container">
            <div className="section-header">
              <div className="bb-eyebrow mono">
                <span className="bb-chev">&lt;</span>
                <TypewriterText text="ENTERPRISE GOVERNANCE" />
                <span className="bb-chev">&gt;</span>
              </div>
              <SplitTextReveal
                as="h2"
                text="Built for strict multi-client audit controls."
                highlightWords={['multi-client', 'audit']}
                className="bb-h2"
              />
              <p>
                Engineered so a bookkeeper assigned to Client A can never view Client B, and every
                QuickBooks sync leaves verifiable proof.
              </p>
            </div>

            <div className="bb-bento-2x2">
              <article className="bb-cell-card">
                <span className="mono bb-cell-kicker">01 · DATABASE ISOLATION</span>
                <h3>PostgreSQL 16 Force Row-Level Security</h3>
                <p>
                  Every tenant table enforces <code>FORCE ROW LEVEL SECURITY</code> plus{' '}
                  <code>RESTRICTIVE</code> client-scope policies, Argon2id hashing, and CSRF-protected
                  DB-backed sessions.
                </p>
              </article>

              <article className="bb-cell-card">
                <span className="mono bb-cell-kicker">02 · CRYPTOGRAPHIC VAULT</span>
                <h3>AES-256-GCM Token Vault &amp; TOTP</h3>
                <p>
                  QuickBooks OAuth tokens are encrypted with per-record 96-bit nonces and atomic
                  refresh locking, plus optional TOTP 2FA step-up verification for bill approvals.
                </p>
              </article>

              <article className="bb-cell-card">
                <span className="mono bb-cell-kicker">03 · IDEMPOTENT RELIABILITY</span>
                <h3>Safe Retries &amp; Duplicate Guards</h3>
                <p>
                  SHA-256 document hashes, canonical vendor/invoice/date/total fingerprints, and
                  transactional worker leases prevent duplicate extractions or QuickBooks posts.
                </p>
              </article>

              <article className="bb-cell-card">
                <span className="mono bb-cell-kicker">04 · COMPLIANCE LOGS</span>
                <h3>Append-Only Audit Trail</h3>
                <p>
                  Every AI extraction, human line adjustment, tolerance override, and QuickBooks sync
                  writes an immutable audit log entry with actor, reason, and timestamp.
                </p>
              </article>
            </div>
          </div>
        </section>

        {/* 6. PRICING */}
        <section id="pricing" className="section">
          <div className="container">
            <div className="section-header">
              <div className="bb-eyebrow mono">
                <span className="bb-chev">&lt;</span>
                <TypewriterText text="TRANSPARENT PRICING" />
                <span className="bb-chev">&gt;</span>
              </div>
              <SplitTextReveal
                as="h2"
                text="Simple pricing scaled for bookkeeping firms."
                highlightWords={['bookkeeping', 'firms']}
                className="bb-h2"
              />
              <p>Start with a free 25-document pilot. Upgrade only when your team is ready.</p>
            </div>

            <div className="grid-3">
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
                <Link href="/signup" className="btn btn-weave-outline pricing-cta">
                  Start 25-Doc Free Pilot
                </Link>
              </article>

              <article className="card pricing-card card-highlight">
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="mono card-eyebrow" style={{ color: 'var(--blue)' }}>
                      PRO · POPULAR
                    </span>
                    <span className="bb-lint-pill green">Recommended</span>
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
                <Link href="/signup" className="btn btn-weave-primary pricing-cta">
                  Create Firm Workspace
                </Link>
              </article>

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
                <Link href="/signup" className="btn btn-weave-outline pricing-cta">
                  Get Started
                </Link>
              </article>
            </div>
          </div>
        </section>

        {/* 7. FAQ ACCORDION */}
        <section id="faq" className="section section-muted">
          <div className="container" style={{ maxWidth: 860 }}>
            <div className="section-header">
              <div className="bb-eyebrow mono">
                <span className="bb-chev">&lt;</span>
                <TypewriterText text="FAQ" />
                <span className="bb-chev">&gt;</span>
              </div>
              <SplitTextReveal
                as="h2"
                text="Questions finance teams ask before switching."
                highlightWords={['finance', 'teams']}
                className="bb-h2"
              />
            </div>

            <FaqAccordion />
          </div>
        </section>

        {/* 8. BOTTOM CTA BAND */}
        <section className="cta-band-dark">
          <div className="container" style={{ textAlign: 'center', maxWidth: 680 }}>
            <div className="bb-eyebrow mono" style={{ color: '#94a3b8' }}>
              <span className="bb-chev">&lt;</span>
              <TypewriterText text="START YOUR PILOT" />
              <span className="bb-chev">&gt;</span>
            </div>
            <SplitTextReveal
              as="h2"
              text="Stop checking supplier PDFs by hand."
              highlightWords={['PDFs', 'hand']}
              className="cf-h2"
            />
            <p className="cta-sub">
              Create your isolated firm workspace in 30 seconds and reconcile your first 25 invoices
              against Purchase Orders &amp; Receipts free.
            </p>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 12, flexWrap: 'wrap' }}>
              <Link href="/signup" className="btn btn-light btn-lg">
                <span>Start 25-Doc Free Pilot</span>
                <ArrowRightIcon />
              </Link>
              <Link href="/login" className="btn btn-dark-outline btn-lg">
                Open Live Demo Workspace
              </Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="footer">
        <div
          className="container"
          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16 }}
        >
          <span className="mono" style={{ fontSize: '0.78rem' }}>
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
