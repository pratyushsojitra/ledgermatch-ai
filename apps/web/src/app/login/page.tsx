'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { BrandMarkSvg } from '../../components/Icons';
import { GoogleAuthButton } from '../../components/GoogleAuthButton';
import { Spinner } from '../../components/Spinner';
import { apiFetch } from '../../lib/api';

const OAUTH_ERRORS: Record<string, string> = {
  google_cancelled: 'Google sign-in was cancelled.',
  google_state_invalid: 'Google sign-in expired or failed security verification. Please try again.',
  google_token_failed: 'Failed to exchange Google sign-in token. Please try again.',
  google_userinfo_failed: 'Could not read your Google profile. Please try again.',
  google_email_unverified: 'Your Google account email must be verified to sign in.',
  verify_existing_account:
    'An unverified password account already exists for this email. Sign in with your password or verify email first.',
  account_disabled: 'This workspace membership is disabled.',
};

const DEMO_EMAIL = process.env.NEXT_PUBLIC_DEMO_EMAIL?.trim() ?? '';
const DEMO_PASSWORD = process.env.NEXT_PUBLIC_DEMO_PASSWORD ?? '';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const code = new URLSearchParams(window.location.search).get('error');
    if (code) {
      setError(OAUTH_ERRORS[code] ?? 'Sign in failed');
    }
  }, []);

  async function submitCredentials(nextEmail: string, nextPassword: string) {
    setError(null);
    const trimmedEmail = nextEmail.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{ emailVerified?: boolean; user?: { emailVerified?: boolean } }>(
        '/v1/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({ email: trimmedEmail, password: nextPassword }),
        },
      );
      const isVerified = res.emailVerified ?? res.user?.emailVerified ?? true;
      if (!isVerified) {
        router.push(`/verify-email?email=${encodeURIComponent(trimmedEmail)}`);
        return;
      }
      router.push('/dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await submitCredentials(email, password);
  }

  async function handleDemoLogin() {
    if (!DEMO_EMAIL || !DEMO_PASSWORD) return;
    setEmail(DEMO_EMAIL);
    setPassword(DEMO_PASSWORD);
    await submitCredentials(DEMO_EMAIL, DEMO_PASSWORD);
  }

  return (
    <main className="auth-shell">
      <div className="auth-card">
        <Link href="/" className="brand" style={{ marginBottom: 20 }}>
          <span className="brand-mark">
            <BrandMarkSvg />
          </span>
          <span>LedgerMatch</span>
        </Link>

        <h1 style={{ fontSize: '1.45rem', marginBottom: 6 }}>Sign in to your workspace</h1>
        <p style={{ color: 'var(--muted)', fontSize: '0.9rem', marginBottom: 22 }}>
          Review AP exceptions and sync approved bills to QuickBooks Online.
        </p>

        {error && <div className="error-box">{error}</div>}

        <GoogleAuthButton />

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label htmlFor="email">Work Email</label>
            <input
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@bookkeepingfirm.com"
            />
          </div>

          <div className="form-group">
            <label htmlFor="password">Password</label>
            <input
              id="password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: '100%', marginTop: 8 }}
            disabled={loading}
          >
            {loading ? <Spinner size={16} label="Signing in..." /> : 'Sign In'}
          </button>
        </form>

        {DEMO_EMAIL && DEMO_PASSWORD && (
          <div
            style={{
              marginTop: 16,
              padding: 12,
              borderRadius: 10,
              background: 'var(--surface-2)',
              border: '1px solid var(--border)',
            }}
          >
            <div style={{ fontSize: '0.8rem', color: 'var(--muted)', marginBottom: 8 }}>
              Evaluating LedgerMatch? Launch the pre-seeded demo workspace with sample POs, receipts, and flagged exceptions:
            </div>
            <button
              type="button"
              onClick={handleDemoLogin}
              disabled={loading}
              className="btn btn-secondary"
              style={{
                width: '100%',
                borderColor: 'var(--accent)',
                color: '#065f46',
                background: '#ecfdf5',
                cursor: loading ? 'wait' : 'pointer',
              }}
            >
              {loading ? <Spinner size={15} label="Signing in..." /> : '1-Click Live Demo Sign In'}
            </button>
          </div>
        )}

        <p style={{ color: 'var(--muted)', fontSize: '0.88rem', marginTop: 20, textAlign: 'center' }}>
          New firm?{' '}
          <Link href="/signup" style={{ color: 'var(--primary)', fontWeight: 600 }}>
            Create workspace
          </Link>
        </p>
      </div>
    </main>
  );
}
