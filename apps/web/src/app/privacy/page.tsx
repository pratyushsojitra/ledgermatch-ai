import Link from 'next/link';

export default function PrivacyPage() {
  return (
    <main className="container" style={{ padding: '48px 20px', maxWidth: 820 }}>
      <div style={{ marginBottom: 20 }}>
        <Link href="/" className="btn btn-secondary">
          ← Back to Home
        </Link>
      </div>
      <article className="card" style={{ padding: 28, lineHeight: 1.7 }}>
        <h1>Privacy Policy</h1>
        <p style={{ color: 'var(--muted)', fontSize: '0.86rem' }}>
          Effective Date: December 2026 • LedgerMatch AI
        </p>
        <h3>1. Data Isolation &amp; Encryption</h3>
        <p>
          All tenant accounting records (invoices, POs, receipts, audit logs) are protected by PostgreSQL
          Row-Level Security (RLS). QuickBooks Online OAuth tokens and TOTP 2FA secrets are encrypted at rest
          with AES-256-GCM and tenant-scoped AAD.
        </p>
        <h3>2. Document Extraction &amp; Zero-Data-Retention AI</h3>
        <p>
          Uploaded PDFs are stored in isolated private object storage. Production extraction uses configured
          paid/zero-data-retention AI endpoints solely to extract structured line items for your workspace.
        </p>
        <h3>3. Retention &amp; Deletion</h3>
        <p>
          Retention windows apply per workspace configuration (default 90 days for archived source artifacts,
          while immutable financial audit logs preserve compliance trails). Contact{' '}
          <a href="mailto:support@ledgermatch.app">support@ledgermatch.app</a> for workspace deletion requests.
        </p>
      </article>
    </main>
  );
}
