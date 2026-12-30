'use client';

import { useState } from 'react';
import Link from 'next/link';
import { apiFetch } from '../../lib/api';
import { Spinner } from '../../components/Spinner';

export default function ResetPasswordPage() {
  const [token, setToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await apiFetch('/v1/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token: token.trim(), newPassword }),
      });
      setDone(true);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Reset failed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="container" style={{ maxWidth: 460, padding: '64px 20px' }}>
      <div className="card">
        <h1 style={{ marginBottom: 8 }}>Reset Password</h1>
        {done ? (
          <p style={{ color: 'var(--accent)', marginBottom: 12 }}>
            Password updated and all prior sessions revoked. <Link href="/login">Sign in</Link>
          </p>
        ) : (
          <form onSubmit={handleSubmit} style={{ display: 'grid', gap: 12 }}>
            {err && <p style={{ color: 'var(--danger)' }}>{err}</p>}
            <input
              type="text"
              required
              placeholder="Reset token"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <input
              type="password"
              required
              minLength={8}
              placeholder="New password (min 8 chars)"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
            <button type="submit" disabled={busy} className="btn btn-primary">
              {busy ? <Spinner size={16} label="Resetting..." /> : 'Reset Password'}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
