const rawApiUrl = (process.env.NEXT_PUBLIC_API_URL ?? '').trim();
export const API_URL =
  rawApiUrl === 'same-origin'
    ? ''
    : rawApiUrl || (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:4000');

const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function getCsrfToken(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith('lm_csrf='));
  return match ? decodeURIComponent(match.slice('lm_csrf='.length)) : null;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const csrf = STATE_CHANGING.has(method) ? getCsrfToken() : null;

  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return data as T;
}
