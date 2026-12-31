'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { BrandMarkSvg } from '../../components/Icons';
import { GoogleAuthButton } from '../../components/GoogleAuthButton';
import { Spinner } from '../../components/Spinner';
import { apiFetch } from '../../lib/api';

export default function SignupPage() {
  const router = useRouter();
  const [fullName, setFullName] = useState('');
  const [firmName, setFirmName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Please enter a valid work email address.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{ emailSent?: boolean; emailVerified?: boolean }>('/v1/auth/signup', {
        method: 'POST',
        body: JSON.stringify({
          fullName: fullName.trim(),
          firmName: firmName.trim(),
          email: trimmedEmail,
          password,
        }),
      });
      if (res.emailVerified) {
        router.push('/dashboard');
      } else {
        const sentParam = res.emailSent ? '1' : '0';
        router.push(`/verify-email?email=${encodeURIComponent(trimmedEmail)}&sent=${sentParam}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Signup failed. Please try again.');
    } finally {
      setLoading(false);
    }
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

        <h1 style={{ fontSize: '1.45rem', marginBottom: 6 }}>Create your firm workspace</h1>
        <p style={{ color: 'var(--muted)', fontSize: '0.9rem', marginBottom: 22 }}>
          Includes isolated PostgreSQL RLS tenant, default client alias, and 25-doc pilot.
        </p>

        {error && <div className="error-box">{error}</div>}

        <GoogleAuthButton />

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label htmlFor="fullName">Your Name</label>
            <input
              id="fullName"
              name="fullName"
              type="text"
              autoComplete="name"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Aarav Patel"
            />
          </div>

          <div className="form-group">
            <label htmlFor="firmName">Bookkeeping Firm / Company</label>
            <input
              id="firmName"
              name="firmName"
              type="text"
              autoComplete="organization"
              required
              value={firmName}
              onChange={(e) => setFirmName(e.target.value)}
              placeholder="Apex Bookkeeping LLC"
            />
          </div>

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
              placeholder="aarav@apexbookkeeping.com"
            />
          </div>

          <div className="form-group">
            <label htmlFor="password">Password (min 8 chars)</label>
            <input
              id="password"
              type="password"
              required
              minLength={8}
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
            {loading ? <Spinner size={16} label="Creating workspace..." /> : 'Start Free Pilot'}
          </button>
        </form>

        <p style={{ color: 'var(--muted)', fontSize: '0.88rem', marginTop: 20, textAlign: 'center' }}>
          Already have an account?{' '}
          <Link href="/login" style={{ color: 'var(--primary)', fontWeight: 600 }}>
            Sign In
          </Link>
        </p>
      </div>
    </main>
  );
}
