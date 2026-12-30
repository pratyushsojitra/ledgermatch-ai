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

interface ApiErrorBody {
  error?: string;
  message?: string;
  issues?: Array<{ path?: string; message?: string }>;
}

const ERROR_MESSAGES: Record<string, string> = {
  EMAIL_NOT_VERIFIED: 'Please verify your email address before continuing.',
  INVALID_CREDENTIALS: 'Incorrect email or password. Please check your credentials and try again.',
  EMAIL_ALREADY_EXISTS: 'An account with this email already exists. Please sign in instead.',
  ACCOUNT_DISABLED: 'Your account has been disabled. Please contact your workspace administrator.',
  INVALID_OR_EXPIRED_TOKEN: 'This verification or reset token is invalid or has expired. Please request a new one.',
  RATE_LIMITED: 'Too many requests. Please wait a few minutes and try again.',
  RATE_LIMIT_EXCEEDED: 'Too many requests. Please wait a few minutes and try again.',
  CSRF_ORIGIN_MISMATCH: 'Security check failed (origin mismatch). Please refresh the page and try again.',
  CSRF_TOKEN_INVALID: 'Security session expired. Please refresh the page and try again.',
  UNAUTHENTICATED: 'Your session has expired. Please sign in again.',
  FORBIDDEN: 'You do not have permission to perform this action.',
  TOTP_REQUIRED: 'Two-factor authentication code is required for this action.',
  INVALID_TOTP: 'Invalid authenticator code. Please try again.',
  MAKER_CHECKER_VIOLATION: 'Two-person approval is enabled: you cannot approve an invoice you uploaded.',
  PILOT_LIMIT_REACHED: 'Your free pilot document limit has been reached. Please upgrade your plan to continue.',
  PLAN_QUOTA_EXCEEDED: 'Your monthly plan quota has been reached. Please upgrade your plan to continue.',
  VALIDATION_ERROR: 'Please check the highlighted details and enter valid information.',
  INTERNAL_SERVER_ERROR: 'Something went wrong on our server. Please try again in a moment.',
};

export function formatApiError(status: number, data: unknown): string {
  const body = (data && typeof data === 'object' ? data : {}) as ApiErrorBody;

  if (Array.isArray(body.issues) && body.issues.length > 0) {
    const first = body.issues[0];
    if (first?.path === 'email') return 'Please enter a valid email address.';
    if (first?.path === 'password' || first?.path === 'newPassword') {
      return first.message || 'Password must be at least 8 characters long.';
    }
    if (first?.message) {
      return first.path ? `${first.path}: ${first.message}` : first.message;
    }
  }

  if (typeof body.message === 'string' && body.message.trim().length > 0 && !/^[A-Z0-9_]+$/.test(body.message.trim())) {
    return body.message.trim();
  }

  if (typeof body.error === 'string' && body.error.trim().length > 0) {
    const code = body.error.trim();
    if (ERROR_MESSAGES[code]) return ERROR_MESSAGES[code];
    if (!/^[A-Z0-9_]+$/.test(code)) return code;
    return code
      .toLowerCase()
      .replace(/_/g, ' ')
      .replace(/^\w/, (c) => c.toUpperCase()) + '.';
  }

  if (status === 401) return 'Please sign in to continue.';
  if (status === 403) return 'You do not have permission to perform this action.';
  if (status === 404) return 'The requested item was not found.';
  if (status >= 500) return 'Server error occurred. Please try again in a moment.';
  return `Request failed (${status}). Please try again.`;
}

export async function extractApiError(res: Response): Promise<string> {
  const data = await res.json().catch(() => ({}));
  return formatApiError(res.status, data);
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
    throw new Error(formatApiError(res.status, data));
  }
  return data as T;
}
