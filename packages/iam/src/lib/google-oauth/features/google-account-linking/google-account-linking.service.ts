import { Inject, Injectable } from '@nestjs/common';

import {
  COLLECTIONS,
  GOOGLE_CLOCK_TOKEN,
  GOOGLE_IDENTITY_VERIFIER_TOKEN,
  GOOGLE_PERSISTENCE_TOKEN,
  GoogleOAuthDomainError,
  assertRevision,
  assertTenantUserScope,
  newDocumentId,
  revisionedFields,
  sanitizeGoogleAvatarUrl,
  type ContentPersistence,
  type GoogleIdentityVerifierPort,
  type GoogleLinkDto,
  type GoogleLinkResponseDto,
  type GoogleOAuthClockPort,
  type OutboxEventDoc,
  type PersistenceLoginIdentity,
  type TenantActorPrincipal,
  type VerifiedGoogleIdentity,
} from '../../shared';

/**
 * C06 — link a Google identity to an already authenticated tenant user.
 *
 * Only TENANT principals may link. The Google email must match the current
 * account email (case-insensitive) and neither side may already be bound to a
 * different identity. Updates are revision-checked and emit `user.google_linked`.
 */
@Injectable()
export class GoogleAccountLinkingService {
  constructor(
    @Inject(GOOGLE_PERSISTENCE_TOKEN)
    private readonly persistence: ContentPersistence,
    @Inject(GOOGLE_CLOCK_TOKEN)
    private readonly clock: GoogleOAuthClockPort,
    @Inject(GOOGLE_IDENTITY_VERIFIER_TOKEN)
    private readonly verifier: GoogleIdentityVerifierPort,
  ) {}

  async linkAccount(
    actor: TenantActorPrincipal,
    input: GoogleLinkDto,
  ): Promise<GoogleLinkResponseDto> {
    assertTenantUserScope(actor);
    if (!input || typeof input !== 'object') {
      throw new GoogleOAuthDomainError(
        400,
        'AUTH.INVALID_GOOGLE_PAYLOAD',
        'Invalid Google link payload.',
        'auth.invalidGooglePayload',
      );
    }
    if (
      input.expectedUserVersion !== undefined &&
      (typeof input.expectedUserVersion !== 'number' ||
        !Number.isInteger(input.expectedUserVersion))
    ) {
      throw new GoogleOAuthDomainError(
        400,
        'AUTH.INVALID_GOOGLE_PAYLOAD',
        'expectedUserVersion must be an integer.',
        'auth.invalidGooglePayload',
      );
    }
    const identity = await this.verifyIdentity(input.idToken);
    // RLS: the signed-in seller may see its own user row (`app.current_tenant`
    // + `app.seller_user`) and detect conflicts by `app.login_google_sub`.
    const scopedPersistence = this.scopedPersistence(this.persistence, {
      email: identity.email,
      googleSub: identity.googleSub,
      tenantId: actor.tenantId,
      sellerUserId: actor.userId,
    });

    if (identity.email !== actor.email.trim().toLowerCase()) {
      throw new GoogleOAuthDomainError(
        409,
        'AUTH.GOOGLE_IDENTITY_CONFLICT',
        'The Google account email does not match the signed-in account.',
        'auth.googleIdentityConflict',
      );
    }

    const user = await scopedPersistence
      .collection(COLLECTIONS.USERS)
      .findById(actor.userId);
    if (
      !user ||
      user.deletedAt !== null ||
      user.tenantId !== actor.tenantId ||
      user.status === 'LOCKED'
    ) {
      throw new GoogleOAuthDomainError(
        403,
        'AUTH.ACCOUNT_SUSPENDED',
        'This account or workspace is suspended.',
        'auth.accountSuspended',
      );
    }

    if (user.googleSub !== null && user.googleSub !== identity.googleSub) {
      throw this.identityConflict();
    }

    const conflicting = await scopedPersistence
      .collection(COLLECTIONS.USERS)
      .findOne(
        (doc) =>
          doc.id !== user.id &&
          doc.deletedAt === null &&
          doc.googleSub !== null &&
          doc.googleSub === identity.googleSub,
      );
    if (conflicting) {
      throw this.identityConflict();
    }

    assertRevision(user.version, input.expectedUserVersion);

    const nowIso = this.clock.nowIso();
    const updated = await scopedPersistence.runInTransaction(
      `google-link:${user.id}`,
      async (tx) => {
        // Re-check optimistic revision inside the transaction and update the
        // user row before writing the outbox event so PostgreSQL RLS sees a
        // linked ACTIVE user.
        const savedUser = await tx
          .collection(COLLECTIONS.USERS)
          .update(user.id, (current) => {
            if (current.deletedAt !== null || current.status === 'LOCKED') {
              throw new GoogleOAuthDomainError(
                403,
                'AUTH.ACCOUNT_SUSPENDED',
                'This account or workspace is suspended.',
                'auth.accountSuspended',
              );
            }
            if (
              current.googleSub !== null &&
              current.googleSub !== identity.googleSub
            ) {
              throw this.identityConflict();
            }
            assertRevision(current.version, input.expectedUserVersion);
            return {
              ...current,
              googleSub: identity.googleSub,
              avatarUrl: current.avatarUrl ?? identity.avatarUrl,
              ...revisionedFields(current.version, nowIso),
            };
          });

        await tx
          .collection(COLLECTIONS.OUTBOX_EVENTS)
          .insert(this.outboxEvent(user.tenantId, user.id, nowIso));

        return savedUser;
      },
    );

    return {
      userId: updated.id,
      tenantId: updated.tenantId,
      email: updated.email,
      googleSubLinked: true,
      linkedAt: nowIso,
      version: updated.version,
    };
  }

  private scopedPersistence(
    persistence: ContentPersistence,
    identity: PersistenceLoginIdentity,
  ): ContentPersistence {
    return persistence.forLoginIdentity
      ? persistence.forLoginIdentity(identity)
      : persistence;
  }

  private async verifyIdentity(
    idToken: unknown,
  ): Promise<VerifiedGoogleIdentity> {
    const rawToken = typeof idToken === 'string' ? idToken.trim() : '';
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
    if (!email.includes('@') || verified.googleSub.trim().length === 0) {
      throw new GoogleOAuthDomainError(
        401,
        'AUTH.GOOGLE_TOKEN_INVALID',
        'Google ID token does not carry a usable identity.',
        'auth.googleTokenInvalid',
      );
    }
    return {
      googleSub: verified.googleSub.trim(),
      email,
      emailVerified: true,
      fullName: verified.fullName.trim(),
      avatarUrl: sanitizeGoogleAvatarUrl(verified.avatarUrl),
    };
  }

  private identityConflict(): GoogleOAuthDomainError {
    return new GoogleOAuthDomainError(
      409,
      'AUTH.GOOGLE_IDENTITY_CONFLICT',
      'This Google identity is already linked to a different account.',
      'auth.googleIdentityConflict',
    );
  }

  private outboxEvent(
    tenantId: string,
    userId: string,
    nowIso: string,
  ): OutboxEventDoc {
    return {
      id: newDocumentId(),
      tenantId,
      aggregateType: 'user',
      aggregateId: userId,
      type: 'user.google_linked',
      payloadJson: JSON.stringify({ userId, tenantId, via: 'google' }),
      createdAt: nowIso,
    };
  }
}
