import { Inject, Injectable, Optional } from '@nestjs/common';

import {
  COLLECTIONS,
  GOOGLE_CLOCK_TOKEN,
  GOOGLE_IDENTITY_VERIFIER_TOKEN,
  GOOGLE_ONBOARDING_TOKEN_PORT,
  GOOGLE_PERSISTENCE_TOKEN,
  GoogleOAuthDomainError,
  TENANT_SUSPENSION_CHECK_PORT,
  type ContentPersistence,
  type GoogleIdentityVerifierPort,
  type GoogleOAuthClockPort,
  type GoogleOnboardingTokenPort,
  type GooglePublicConfigDto,
  type TenantSuspensionCheckPort,
  type VerifiedGoogleIdentity,
  sanitizeGoogleAvatarUrl,
} from '../../shared';

/**
 * C03 — public Google OAuth configuration and pre-authentication identity
 * verification for the seller (tenant) portal.
 *
 * Invariants:
 *  - `enabled` is derived only from a configured client id.
 *  - A Google token is accepted only when Google marks the email verified.
 *  - Normalized email is trimmed/lower-cased and avatar URLs are sanitized.
 *  - Platform staff identities can never enter the tenant Google portal.
 */
@Injectable()
export class GoogleTokenAuthService {
  constructor(
    @Inject(GOOGLE_PERSISTENCE_TOKEN)
    private readonly persistence: ContentPersistence,
    @Inject(GOOGLE_CLOCK_TOKEN)
    private readonly clock: GoogleOAuthClockPort,
    @Inject(GOOGLE_IDENTITY_VERIFIER_TOKEN)
    private readonly verifier: GoogleIdentityVerifierPort,
    @Optional()
    @Inject(GOOGLE_ONBOARDING_TOKEN_PORT)
    private readonly _onboarding?: GoogleOnboardingTokenPort,
    @Optional()
    @Inject(TENANT_SUSPENSION_CHECK_PORT)
    private readonly _suspensionCheck?: TenantSuspensionCheckPort,
  ) {}

  getPublicConfig(): GooglePublicConfigDto {
    const clientId = this.verifier.getPublicConfig().clientId ?? null;
    return { enabled: Boolean(clientId), clientId };
  }

  /**
   * Verifies a Google ID token and returns the canonical identity used by the
   * tenant portal. Throws `401 AUTH.GOOGLE_TOKEN_INVALID` for any unusable
   * token and `403 AUTH.GOOGLE_PLATFORM_ACCOUNT_FORBIDDEN` for platform staff.
   */
  async verifyGoogleCredential(
    idToken: string | null | undefined,
  ): Promise<VerifiedGoogleIdentity> {
    const rawToken = idToken?.trim() ?? '';
    if (rawToken.length === 0) {
      throw new GoogleOAuthDomainError(
        401,
        'AUTH.GOOGLE_TOKEN_INVALID',
        'Google ID token is required.',
        'auth.googleTokenInvalid',
      );
    }

    const verified = await this.verifier.verifyIdToken(rawToken);
    if (!verified.emailVerified) {
      throw new GoogleOAuthDomainError(
        401,
        'AUTH.GOOGLE_TOKEN_INVALID',
        'Google account email is not verified.',
        'auth.googleTokenInvalid',
      );
    }

    const email = verified.email.trim().toLowerCase();
    if (email.length === 0 || !email.includes('@')) {
      throw new GoogleOAuthDomainError(
        401,
        'AUTH.GOOGLE_TOKEN_INVALID',
        'Google ID token does not carry a usable email.',
        'auth.googleTokenInvalid',
      );
    }

    const identity: VerifiedGoogleIdentity = {
      googleSub: verified.googleSub.trim(),
      email,
      emailVerified: true,
      fullName: verified.fullName.trim(),
      avatarUrl: sanitizeGoogleAvatarUrl(verified.avatarUrl),
    };

    if (identity.googleSub.length === 0) {
      throw new GoogleOAuthDomainError(
        401,
        'AUTH.GOOGLE_TOKEN_INVALID',
        'Google ID token does not carry a subject identifier.',
        'auth.googleTokenInvalid',
      );
    }

    await this.assertNotPlatformAccount(identity.email);
    return identity;
  }

  /** Platform (ORCA staff) identities must never sign in through Google. */
  async assertNotPlatformAccount(email: string): Promise<void> {
    const normalized = email.trim().toLowerCase();
    if (normalized.length === 0) return;
    const platformUser = await this.persistence
      .collection(COLLECTIONS.PLATFORM_USERS)
      .findOne(
        (doc) =>
          doc.deletedAt === null &&
          doc.email.trim().toLowerCase() === normalized,
      );
    if (platformUser) {
      throw this.platformAccountForbidden();
    }
  }

  platformAccountForbidden(): GoogleOAuthDomainError {
    return new GoogleOAuthDomainError(
      403,
      'AUTH.GOOGLE_PLATFORM_ACCOUNT_FORBIDDEN',
      'Platform accounts cannot sign in via Seller Google OAuth.',
      'auth.googlePlatformAccountForbidden',
    );
  }
}
