'use client';

import { useEffect } from 'react';
import { API_URL } from '../lib/api';

/** Silently pings API /health on landing page load so cold free-tier containers wake cleanly. */
export function BackendWarmup() {
  useEffect(() => {
    const url = API_URL ? `${API_URL}/health` : '/api/backend-health';
    fetch(url, { cache: 'no-store' }).catch(() => {});
  }, []);

  return null;
}
