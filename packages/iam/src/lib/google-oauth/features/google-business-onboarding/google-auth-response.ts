/** Structural subset of the Express response used by the onboarding cookie flow. */
export interface GoogleAuthResponsePort {
  cookie(
    name: string,
    value: string,
    options: GoogleRefreshCookieOptions,
  ): void;
  setHeader(name: string, value: string): void;
}

export interface GoogleRefreshCookieOptions {
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly sameSite: 'strict';
  readonly path: string;
  readonly expires?: Date;
}

export const GOOGLE_REFRESH_COOKIE_NAME = 'orca_refresh';
export const GOOGLE_REFRESH_COOKIE_PATH = '/api/v1/auth';

export function buildGoogleRefreshCookieOptions(
  rememberSession: boolean,
  expiresAt: Date,
): GoogleRefreshCookieOptions {
  const nodeEnv = process.env['NODE_ENV'] ?? 'production';
  return {
    httpOnly: true,
    secure: !['development', 'test'].includes(nodeEnv),
    sameSite: 'strict',
    path: GOOGLE_REFRESH_COOKIE_PATH,
    ...(rememberSession ? { expires: expiresAt } : {}),
  };
}
