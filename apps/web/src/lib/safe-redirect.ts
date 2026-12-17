/**
 * Prevents Open Redirect attacks (e.g. ?next=//evil.com or ?next=https://evil.com).
 * Only allows internal relative paths starting with a single '/'.
 */
export function getSafeInternalRedirect(candidate: string | null | undefined, fallback = '/dashboard'): string {
  if (!candidate) return fallback;
  const trimmed = candidate.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return fallback;
  }
  return trimmed;
}
