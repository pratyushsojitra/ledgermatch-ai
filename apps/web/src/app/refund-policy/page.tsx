import Link from 'next/link';

export default function RefundPolicyPage() {
  return (
    <main className="container" style={{ padding: '48px 20px', maxWidth: 820 }}>
      <div style={{ marginBottom: 20 }}>
        <Link href="/" className="btn btn-secondary">
          ← Back to Home
        </Link>
      </div>
      <article className="card" style={{ padding: 28, lineHeight: 1.7 }}>
        <h1>Refund &amp; Cancellation Policy</h1>
        <p style={{ color: 'var(--muted)', fontSize: '0.86rem' }}>
          Effective Date: December 2026 • LedgerMatch AI
        </p>
        <h3>1. Cancel Anytime</h3>
        <p>
          You may cancel your Starter, Pro, or Enterprise subscription at any time from the Billing Portal in
          your dashboard. Your workspace retains paid access until the end of your current billing period.
        </p>
        <h3>2. 7-Day Refund Window</h3>
        <p>
          For first-time paid upgrades, you may request a full refund within 7 days of initial billing if the
          service does not fit your accounting workflow. Refunds return to your original payment method in 5–10
          business days.
        </p>
        <h3>3. Billing Support</h3>
        <p>
          Email <a href="mailto:support@ledgermatch.app">support@ledgermatch.app</a> with your workspace name
          and invoice reference for billing questions or refund requests.
        </p>
      </article>
    </main>
  );
}
