import Link from 'next/link';

export default function TermsPage() {
  return (
    <main className="container" style={{ padding: '48px 20px', maxWidth: 820 }}>
      <div style={{ marginBottom: 20 }}>
        <Link href="/" className="btn btn-secondary">
          ← Back to Home
        </Link>
      </div>
      <article className="card" style={{ padding: 28, lineHeight: 1.7 }}>
        <h1>Terms of Service</h1>
        <p style={{ color: 'var(--muted)', fontSize: '0.86rem' }}>
          Effective Date: December 2026 • LedgerMatch AI
        </p>
        <h3>1. Scope of Service</h3>
        <p>
          LedgerMatch AI provides AI-assisted invoice extraction and deterministic 3-way Purchase Order / Goods
          Receipt matching for bookkeeping firms and AP teams. LedgerMatch AI never posts bills to QuickBooks
          Online without explicit human approval (or your workspace&apos;s explicitly enabled policy).
        </p>
        <h3>2. Customer Data &amp; Authorization</h3>
        <p>
          You represent that you are authorized to upload vendor invoices, purchase orders, and receipts and to
          connect your QuickBooks Online company file for each client workspace.
        </p>
        <h3>3. Subscriptions &amp; Plan Limits</h3>
        <p>
          Accounts start with a 25-document free Pilot. Paid plans (Starter, Pro, Enterprise) are billed
          monthly via Dodo Payments. Document, client, and seat entitlements apply per plan.
        </p>
        <h3>4. Limitation of Liability</h3>
        <p>
          LedgerMatch AI is an accounting workflow aid and does not replace professional CPA or audit review.
          Aggregate liability is limited to fees paid in the preceding 3 months.
        </p>
      </article>
    </main>
  );
}
