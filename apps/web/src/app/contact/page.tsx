import Link from 'next/link';

export default function ContactPage() {
  return (
    <main className="container" style={{ padding: '48px 20px', maxWidth: 820 }}>
      <div style={{ marginBottom: 20 }}>
        <Link href="/" className="btn btn-secondary">
          ← Back to Home
        </Link>
      </div>
      <article className="card" style={{ padding: 28, lineHeight: 1.7 }}>
        <h1>Contact &amp; Support</h1>
        <p style={{ color: 'var(--muted)', fontSize: '0.86rem' }}>LedgerMatch AI Support</p>
        <p>
          Need help connecting QuickBooks Online, importing PO/GRN CSVs, or managing billing? Reach us directly:
        </p>
        <ul>
          <li>
            <strong>Support &amp; Billing Email:</strong>{' '}
            <a href="mailto:support@ledgermatch.app">support@ledgermatch.app</a>
          </li>
          <li>
            <strong>Response Time:</strong> Within 1 business day
          </li>
        </ul>
      </article>
    </main>
  );
}
