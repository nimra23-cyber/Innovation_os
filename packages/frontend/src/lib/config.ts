/**
 * Resolves the backend base URL (without the trailing /api).
 *
 * - Browser: NEXT_PUBLIC_API_URL. When unset, an empty string is returned and
 *   requests are same-origin `/api/*`, which Next rewrites to BACKEND_URL
 *   (development default: http://localhost:3001).
 * - Server (RSC / route handlers): API_URL, then NEXT_PUBLIC_API_URL, then
 *   BACKEND_URL. A localhost fallback exists only outside production.
 *
 * NEXT_PUBLIC_API_URL is inlined at build time, so it must be referenced with
 * the literal `process.env.NEXT_PUBLIC_API_URL` expression below.
 */
export function apiBaseUrl(): string {
  const publicUrl = process.env.NEXT_PUBLIC_API_URL;

  if (typeof window === 'undefined') {
    const serverUrl =
      process.env.API_URL ??
      publicUrl ??
      process.env.BACKEND_URL ??
      (process.env.NODE_ENV !== 'production' ? 'http://localhost:3001' : '');
    return serverUrl.replace(/\/$/, '');
  }

  return (publicUrl ?? '').replace(/\/$/, '');
}

export class ApiConfigError extends Error {
  constructor() {
    super(
      'The backend URL is not configured. Set NEXT_PUBLIC_API_URL (and API_URL for server rendering).'
    );
    this.name = 'ApiConfigError';
  }
}
