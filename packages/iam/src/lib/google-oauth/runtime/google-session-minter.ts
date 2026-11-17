import { Injectable } from '@nestjs/common';

import { AuthTokens } from '../../adapters/auth-tokens';
import {
  C04_SESSION_MINTER,
  GOOGLE_REFRESH_TTL_MS,
  type GoogleSessionMintInput,
  type GoogleSessionMinterPort,
  type GoogleSessionTokens,
} from '../features/google-session-login';
import { C05_SESSION_MINTER } from '../features/google-business-onboarding';

/**
 * C11 — real session minter for Google logins.
 *
 * Reuses `AuthTokens` so Google sessions are indistinguishable from password
 * sessions to `AuthGuard`/`refresh`: HS256 access token (15 min) + refresh
 * token (7 days) bound to the same `sid`. Only the opaque placeholder minter
 * from the unit harness is replaced.
 */
@Injectable()
export class JwtGoogleSessionMinter implements GoogleSessionMinterPort {
  constructor(private readonly tokens: AuthTokens) {}

  mint(input: GoogleSessionMintInput): GoogleSessionTokens {
    const refreshExpiresAt = new Date(
      input.now.getTime() + GOOGLE_REFRESH_TTL_MS,
    );
    const claims = {
      userId: input.userId,
      tenantId: input.tenantId,
      sessionId: input.sessionId,
    };
    return {
      accessToken: this.tokens.issue(claims, 'access'),
      refreshToken: this.tokens.issue(claims, 'refresh', refreshExpiresAt),
      refreshExpiresAt,
    };
  }
}

/** Nest provider descriptors binding both feature tokens to one implementation. */
export const GOOGLE_SESSION_MINTER_PROVIDERS = [
  JwtGoogleSessionMinter,
  { provide: C04_SESSION_MINTER, useExisting: JwtGoogleSessionMinter },
  { provide: C05_SESSION_MINTER, useExisting: JwtGoogleSessionMinter },
];
