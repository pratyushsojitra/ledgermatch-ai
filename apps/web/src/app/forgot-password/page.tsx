'use client';

import { useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '../../lib/api';
import { Spinner } from '../../components/Spinner';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await apiFetch('/v1/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim() }),
      });
      setSent(true);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="container" style={{ maxWidth: 460, padding: '64px 20px' }}>
      <div className="card">
        <h1 style={{ marginBottom: 8 }}>Forgot Password</h1>
        <p style={{ color: 'var(--muted)', marginBottom: 16 }}>
          Enter your email to receive a one-time password reset token.
        </p>
        {sent && (
          <p style={{ color: 'var(--accent)', marginBottom: 12 }}>
            If an account exists for that email, a reset token has been sent.{' '}
            <Link href="/reset-password">Enter reset token</Link>
          </p>
        )}
        {err && <p style={{ color: 'var(--danger)', marginBottom: 12 }}>{err}</p>}
        <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 12 }}>
          <input
            type="email"
            required
            placeholder="you@firm.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <button type="submit" disabled={busy} className="btn btn-primary">
            {busy ? <Spinner size={16} label="Sending..." /> : 'Send Reset Token'}
          </button>
        </form>
        <p style={{ marginTop: 16, fontSize: '0.88rem' }}>
          <Link href="/login">Back to Sign In</Link>
        </p>
      </div>
    </main>
  );
}
