'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiFetch } from '../../lib/api';
import { Spinner } from '../../components/Spinner';

interface MeCheckResponse {
  user?: {
    email?: string;
    emailVerified?: boolean;
  };
}

export default function VerifyEmailPage() {
  const router = useRouter();
  const [token, setToken] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [loggedIn, setLoggedIn] = useState<boolean | null>(null);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const emailParam = params.get('email');
      const tokenParam = params.get('token');
      const sentParam = params.get('sent');
      if (emailParam) setUserEmail(emailParam);
      if (tokenParam) setToken(tokenParam);
      if (sentParam === '1') {
        setMsg('We sent a verification token to your email. Paste it below to unlock your workspace.');
      } else if (sentParam === '0') {
        setMsg('Your account was created. Click "Resend Verification Email" or paste your token below.');
      }
    }

    apiFetch<MeCheckResponse>('/v1/auth/me')
      .then((me) => {
        setLoggedIn(true);
        if (me.user?.email) setUserEmail(me.user.email);
        if (me.user?.emailVerified) {
          router.replace('/dashboard');
        }
      })
      .catch(() => {
        setLoggedIn(false);
      });
  }, [router]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = token.trim();
    if (!trimmed) {
      setErr('Please paste the verification token from your email.');
      return;
    }
    setBusy(true);
    setMsg(null);
    setErr(null);
    try {
      await apiFetch('/v1/auth/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token: trimmed }),
      });
      setMsg('Email verified! Redirecting to your workspace...');
      setTimeout(() => {
        router.replace('/dashboard');
      }, 600);
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Verification failed. Please check your token.');
    } finally {
      setBusy(false);
    }
  }

  async function handleResend() {
    setResending(true);
    setMsg(null);
    setErr(null);
    try {
      await apiFetch('/v1/auth/resend-verification', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setMsg('A new verification token has been sent. Please check your inbox and spam folder.');
    } catch (error) {
      setErr(error instanceof Error ? error.message : 'Could not resend verification email.');
    } finally {
      setResending(false);
    }
  }

  async function handleSignOut() {
    try {
      await apiFetch('/v1/auth/logout', { method: 'POST', body: JSON.stringify({}) });
    } catch {
      // Ignore logout errors and navigate back to login
    }
    router.replace('/login');
  }

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <Link href="/" className="brand" style={{ marginBottom: 20 }}>
          <span className="brand-mark">LM</span>
          <span>LedgerMatch</span>
        </Link>

        <h1 style={{ fontSize: '1.45rem', marginBottom: 6 }}>Verify your email address</h1>
        <p style={{ color: 'var(--muted)', fontSize: '0.9rem', marginBottom: 18 }}>
          {userEmail
            ? `To keep your financial workspace secure, please verify ${userEmail} before entering the dashboard.`
            : 'Please verify your email address before entering the dashboard.'}
        </p>

        {msg && (
          <div
            className="badge pill-ok"
            style={{ display: 'block', padding: '10px 14px', borderRadius: 10, marginBottom: 14 }}
          >
            {msg}
          </div>
        )}
        {err && <div className="error-box">{err}</div>}

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label htmlFor="verifyToken">Verification Token</label>
            <input
              id="verifyToken"
              type="text"
              required
              placeholder="Paste the verification token from your email"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="btn btn-primary"
            style={{ width: '100%' }}
          >
            {busy ? <Spinner size={16} label="Verifying..." /> : 'Verify Email & Continue'}
          </button>
        </form>

        {loggedIn && (
          <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
            <button
              type="button"
              onClick={handleResend}
              disabled={resending}
              className="btn btn-secondary"
              style={{ flex: 1 }}
            >
              {resending ? <Spinner size={15} label="Sending..." /> : 'Resend Verification'}
            </button>
            <button
              type="button"
              onClick={handleSignOut}
              className="btn btn-secondary"
            >
              Sign Out
            </button>
          </div>
        )}

        {loggedIn === false && (
          <p style={{ marginTop: 16, fontSize: '0.88rem', color: 'var(--muted)' }}>
            Already verified? <Link href="/login" style={{ color: 'var(--primary)' }}>Sign In</Link>
          </p>
        )}
      </div>
    </main>
  );
}
