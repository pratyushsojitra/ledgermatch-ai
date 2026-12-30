'use client';

import { useEffect, useState } from 'react';
import { API_URL } from '../lib/api';
import { Spinner } from './Spinner';

export function GoogleAuthButton() {
  const [enabled, setEnabled] = useState(false);
  const [redirecting, setRedirecting] = useState(false);

  useEffect(() => {
    let active = true;
    fetch(`${API_URL}/v1/auth/providers`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { googleEnabled: false }))
      .then((data: { googleEnabled?: boolean }) => {
        if (active && data.googleEnabled) {
          setEnabled(true);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  if (!enabled) return null;

  return (
    <div style={{ marginBottom: 18 }}>
      <a
        href={`${API_URL}/v1/auth/google`}
        onClick={() => setRedirecting(true)}
        aria-busy={redirecting}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          width: '100%',
          padding: '11px 14px',
          borderRadius: 10,
          background: '#ffffff',
          color: '#09090b',
          fontWeight: 600,
          fontSize: '0.92rem',
          border: '1px solid #d4d4d8',
          textDecoration: 'none',
          transition: 'background 0.15s ease, border-color 0.15s ease',
        }}
      >
        {redirecting ? (
          <Spinner size={16} label="Connecting to Google..." />
        ) : (
          <>
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
              />
              <path
                fill="#FBBC05"
                d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
              />
            </svg>
            <span>Continue with Google</span>
          </>
        )}
      </a>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          marginTop: 16,
          color: 'var(--muted)',
          fontSize: '0.78rem',
        }}
      >
        <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
        <span>or continue with email</span>
        <div style={{ flex: 1, height: 1, background: 'var(--border)' }} />
      </div>
    </div>
  );
}
