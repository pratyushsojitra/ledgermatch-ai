'use client';

import { useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '../../lib/api';

export default function VerifyEmailPage() {
  const [token, setToken] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      await apiFetch('/v1/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token: token.trim() }),
      });
      setMsg('Email verified! You can now upload invoices and connect QuickBooks.');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Verification failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="container" style={{ maxWidth: 460, padding: '64px 20px' }}>
      <div className="card">
        <h1 style={{ marginBottom: 8 }}>Verify Email</h1>
        <p style={{ color: 'var(--muted)', marginBottom: 16 }}>
          Paste the verification token sent to your email address.
        </p>
        {msg && <p style={{ color: 'var(--accent)', marginBottom: 12 }}>{msg}</p>}
        {err && <p style={{ color: 'var(--danger)', marginBottom: 12 }}>{err}</p>}
        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 12 }}>
          <input
            type="text"
            required
            placeholder="Verification token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          <button type="submit" disabled={busy} className="btn btn-primary">
            {busy ? 'Verifying...' : 'Verify Email'}
          </button>
        </form>
        <p style={{ marginTop: 16, fontSize: '0.88rem' }}>
          <Link href="/dashboard">Back to Dashboard</Link>
        </p>
      </div>
    </main>
  );
}
