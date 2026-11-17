import { GoogleOAuthDomainError } from '../../shared';

/** Minimal request shape needed for the browser Origin/Referer check. */
export interface GoogleAuthRequestPort {
  readonly headers?: Readonly<
    Record<string, string | readonly string[] | undefined>
  >;
}

function firstHeader(value: string | readonly string[] | undefined): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  const [first] = value;
  return first ?? '';
}

function invalidOrigin(): GoogleOAuthDomainError {
  return new GoogleOAuthDomainError(
    403,
    'AUTH.INVALID_ORIGIN',
    'Cross-origin authentication request rejected.',
    'common.forbidden',
  );
}

/**
 * CSRF guard for the two cookie-setting Google endpoints.
 *
 * Mirrors `apps/api/src/app/auth/verify-auth-origin.ts`: when
 * `AUTH_WEB_ORIGIN` is configured and the browser sent `Origin` (or only
 * `Referer`), the origin must match. Direct service/controller calls in unit
 * tests (no request or no browser headers) stay allowed so the harness keeps
 * working; production browsers always send at least one of these headers.
 */
export function verifyGoogleAuthOrigin(request?: GoogleAuthRequestPort): void {
  const configured = process.env['AUTH_WEB_ORIGIN']?.trim() ?? '';
  if (configured.length === 0) return;

  const origin = firstHeader(request?.headers?.['origin']).trim();
  const referer = firstHeader(request?.headers?.['referer']).trim();
  const candidate = origin.length > 0 ? origin : referer;
  if (candidate.length === 0) return;

  let candidateOrigin: string;
  let configuredOrigin: string;
  try {
    candidateOrigin = new URL(candidate).origin;
    configuredOrigin = new URL(configured).origin;
  } catch {
    throw invalidOrigin();
  }
  if (candidateOrigin !== configuredOrigin) {
    throw invalidOrigin();
  }
}
