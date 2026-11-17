import { createHash } from 'node:crypto';

import { contentHash, newDocumentId } from '../../shared';

/** Opaque token pair produced for a freshly authenticated Google session. */
export interface GoogleSessionTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly refreshExpiresAt: Date;
}

export interface GoogleSessionMintInput {
  readonly userId: string;
  readonly tenantId: string;
  readonly sessionId: string;
  readonly rememberSession: boolean;
  readonly now: Date;
}

export interface GoogleSessionMinterPort {
  mint(input: GoogleSessionMintInput): GoogleSessionTokens;
}

/**
 * Nest token used by Wave 3 to swap in the real JWT minter built on
 * `AuthTokens`. Without it (unit harness) the opaque minter keeps every
 * invariant (unique, unforgeable-looking, 7-day refresh window) intact.
 */
export const C04_SESSION_MINTER = Symbol('C04_SESSION_MINTER');

export const GOOGLE_REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Refresh tokens are stored as raw SHA-256 hex so the value matches
 * `AuthTokens.hash()` used by the regular refresh flow (never JSON-hashed).
 */
export function hashGoogleRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createOpaqueSessionMinter(): GoogleSessionMinterPort {
  return {
    mint({ userId, tenantId, sessionId, now }: GoogleSessionMintInput) {
      const refreshExpiresAt = new Date(now.getTime() + GOOGLE_REFRESH_TTL_MS);
      const nonce = newDocumentId();
      return {
        accessToken: `orca.google.access.${contentHash({
          userId,
          tenantId,
          sessionId,
          nonce,
        })}`,
        refreshToken: `orca.google.refresh.${contentHash({
          userId,
          tenantId,
          sessionId,
          nonce,
          refreshExpiresAt: refreshExpiresAt.toISOString(),
        })}`,
        refreshExpiresAt,
      };
    },
  };
}
