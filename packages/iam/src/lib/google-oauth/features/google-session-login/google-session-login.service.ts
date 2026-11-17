import { Inject, Injectable, Optional } from '@nestjs/common';

import {
  ACCESS_TTL_SECONDS,
  type AuthProfile,
} from '../../../domain/auth.types';
import {
  COLLECTIONS,
  GOOGLE_CLOCK_TOKEN,
  GOOGLE_IDENTITY_VERIFIER_TOKEN,
  GOOGLE_ONBOARDING_TOKEN_PORT,
  GOOGLE_PERSISTENCE_TOKEN,
  GoogleOAuthDomainError,
  TENANT_SUSPENSION_CHECK_PORT,
  newDocumentId,
  revisionedFields,
  sanitizeGoogleAvatarUrl,
  type ContentPersistence,
  type GoogleIdentityVerifierPort,
  type GoogleLoginDto,
  type GoogleLoginOutcome,
  type GoogleOAuthClockPort,
  type GoogleOnboardingTokenPort,
  type OutboxEventDoc,
  type PersistenceLoginIdentity,
  type RefreshTokenDoc,
  type TenantDoc,
  type TenantSuspensionCheckPort,
  type UserDoc,
  type VerifiedGoogleIdentity,
} from '../../shared';
import {
  C04_SESSION_MINTER,
  createOpaqueSessionMinter,
  hashGoogleRefreshToken,
  type GoogleSessionMinterPort,
} from './session-minter';

/**
 * C04 — Google session login for the seller portal.
 *
 * Decision table (evaluated in this order):
 *  1. platform staff email              → 403 AUTH.GOOGLE_PLATFORM_ACCOUNT_FORBIDDEN
 *  2. no seller user (sub or email)      → ONBOARDING_REQUIRED + 900s token
 *  3. more than one matching workspace   → 409 AUTH.WORKSPACE_REQUIRED
 *  4. googleSub bound to another subject → 409 AUTH.GOOGLE_IDENTITY_CONFLICT
 *  5. locked user / inactive tenant      → 403 AUTH.ACCOUNT_SUSPENDED
 *  6. PENDING invited staff              → activate + close INVITATION + outbox
 *  7. ACTIVE without googleSub           → auto-link + outbox + lastLoginAt
 *  8. ACTIVE already linked              → lastLoginAt only
 * Every accepted branch persists a RefreshTokenDoc inside one transaction.
 */
@Injectable()
export class GoogleSessionLoginService {
  private readonly minter: GoogleSessionMinterPort;

  constructor(
    @Inject(GOOGLE_PERSISTENCE_TOKEN)
    private readonly persistence: ContentPersistence,
    @Inject(GOOGLE_CLOCK_TOKEN)
    private readonly clock: GoogleOAuthClockPort,
    @Inject(GOOGLE_IDENTITY_VERIFIER_TOKEN)
    private readonly verifier: GoogleIdentityVerifierPort,
    @Inject(GOOGLE_ONBOARDING_TOKEN_PORT)
    private readonly onboardingTokens: GoogleOnboardingTokenPort,
    @Inject(TENANT_SUSPENSION_CHECK_PORT)
    private readonly suspensionCheck: TenantSuspensionCheckPort,
    @Optional()
    @Inject(C04_SESSION_MINTER)
    minter?: GoogleSessionMinterPort,
  ) {
    this.minter = minter ?? createOpaqueSessionMinter();
  }

  async loginWithGoogle(input: GoogleLoginDto): Promise<GoogleLoginOutcome> {
    const idToken =
      input && typeof input === 'object' ? input.idToken : undefined;
    const rawWorkspaceSlug =
      input && typeof input === 'object' ? input.workspaceSlug : undefined;
    if (
      rawWorkspaceSlug !== undefined &&
      typeof rawWorkspaceSlug !== 'string'
    ) {
      throw new GoogleOAuthDomainError(
        400,
        'AUTH.INVALID_GOOGLE_PAYLOAD',
        'Invalid Google login payload.',
        'auth.invalidGooglePayload',
      );
    }
    const identity = await this.verifyIdentity(idToken);
    // Pre-auth RLS: read platform staff + seller users under the verified
    // Google identity (`app.login_email` / `app.login_google_sub`).
    const lookupPersistence = this.scopedPersistence(this.persistence, {
      email: identity.email,
      googleSub: identity.googleSub,
    });
    await this.assertNotPlatformAccount(lookupPersistence, identity.email);
    const tenantFilter = await this.resolveWorkspaceFilter(
      lookupPersistence,
      rawWorkspaceSlug,
    );

    const candidates = await lookupPersistence
      .collection(COLLECTIONS.USERS)
      .findMany(
        (doc) =>
          doc.deletedAt === null &&
          (tenantFilter === null || tenantFilter.has(doc.tenantId)),
      );

    const bySub = candidates.filter(
      (doc) => doc.googleSub === identity.googleSub,
    );
    const matches =
      bySub.length > 0
        ? bySub
        : candidates.filter(
            (doc) => doc.email.trim().toLowerCase() === identity.email,
          );

    if (matches.length > 1) {
      throw new GoogleOAuthDomainError(
        409,
        'AUTH.WORKSPACE_REQUIRED',
        'This Google account belongs to multiple workspaces. Provide workspaceSlug.',
        'auth.workspaceRequired',
      );
    }

    if (matches.length === 0) {
      const onboardingToken = this.onboardingTokens.issue({
        googleSub: identity.googleSub,
        email: identity.email,
        fullName: identity.fullName,
        avatarUrl: identity.avatarUrl,
      });
      return {
        status: 'ONBOARDING_REQUIRED',
        onboardingToken,
        expiresIn: ACCESS_TTL_SECONDS,
        googleProfile: {
          email: identity.email,
          fullName: identity.fullName,
          avatarUrl: identity.avatarUrl,
        },
      };
    }

    const [user] = matches;
    if (!user) {
      throw new Error('Google login invariant violated: matched user missing.');
    }
    if (user.googleSub !== null && user.googleSub !== identity.googleSub) {
      throw new GoogleOAuthDomainError(
        409,
        'AUTH.GOOGLE_IDENTITY_CONFLICT',
        'This workspace account is linked to a different Google identity.',
        'auth.googleIdentityConflict',
      );
    }

    // Tenant-scoped RLS: allow reading the tenant row, invitation tokens,
    // roles and writing refresh token/outbox under `app.current_tenant` +
    // `app.seller_user`.
    const tenantPersistence = this.scopedPersistence(lookupPersistence, {
      email: identity.email,
      googleSub: identity.googleSub,
      tenantId: user.tenantId,
      sellerUserId: user.id,
    });
    const tenant = await tenantPersistence
      .collection(COLLECTIONS.TENANTS)
      .findById(user.tenantId);

    const activeTenant = await this.assertAccountUsable(user, tenant);

    const now = this.clock.now();
    const nowIso = this.clock.nowIso();
    const rememberSession = Boolean(input.rememberSession);
    const sessionId = newDocumentId();
    const session = this.minter.mint({
      userId: user.id,
      tenantId: user.tenantId,
      sessionId,
      rememberSession,
      now,
    });
    const refreshTokenDoc: RefreshTokenDoc = {
      id: sessionId,
      userId: user.id,
      tenantId: user.tenantId,
      platformUserId: null,
      tokenHash: hashGoogleRefreshToken(session.refreshToken),
      expiresAt: session.refreshExpiresAt.toISOString(),
      revokedAt: null,
      rememberSession,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const activated = user.status === 'PENDING';
    const shouldLink = !activated && user.googleSub === null;

    const updatedUser = await tenantPersistence.runInTransaction(
      `google-login:${user.id}`,
      async (tx) => {
        if (activated) {
          await tx.collection(COLLECTIONS.USER_TOKENS).updateMany(
            (doc) =>
              doc.userId === user.id &&
              doc.type === 'INVITATION' &&
              doc.usedAt === null,
            (doc) => ({ ...doc, usedAt: nowIso, updatedAt: nowIso }),
          );
        }

        // Update the user before emitting outbox events so PostgreSQL RLS
        // sees `status = 'ACTIVE'` and non-null `google_sub` during insert.
        const savedUser = await tx
          .collection(COLLECTIONS.USERS)
          .update(user.id, (current) => ({
            ...current,
            status: activated ? 'ACTIVE' : current.status,
            googleSub: current.googleSub ?? identity.googleSub,
            emailVerifiedAt: activated
              ? nowIso
              : (current.emailVerifiedAt ?? nowIso),
            lastLoginAt: nowIso,
            avatarUrl: current.avatarUrl ?? identity.avatarUrl,
            ...revisionedFields(current.version, nowIso),
          }));

        await tx.collection(COLLECTIONS.REFRESH_TOKENS).insert(refreshTokenDoc);

        if (activated) {
          await tx
            .collection(COLLECTIONS.OUTBOX_EVENTS)
            .insert(
              this.outboxEvent(
                user.tenantId,
                user.id,
                'user.invitation_accepted_via_google',
                nowIso,
              ),
            );
        } else if (shouldLink) {
          await tx
            .collection(COLLECTIONS.OUTBOX_EVENTS)
            .insert(
              this.outboxEvent(
                user.tenantId,
                user.id,
                'user.google_linked',
                nowIso,
              ),
            );
        }

        return savedUser;
      },
    );

    const profile = await this.buildProfile(
      tenantPersistence,
      updatedUser,
      activeTenant,
    );

    return {
      status: 'AUTHENTICATED',
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.refreshExpiresAt,
      rememberSession,
      expiresIn: ACCESS_TTL_SECONDS,
      user: profile,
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

  private async assertNotPlatformAccount(
    persistence: ContentPersistence,
    email: string,
  ): Promise<void> {
    const platformUser = await persistence
      .collection(COLLECTIONS.PLATFORM_USERS)
      .findOne(
        (doc) =>
          doc.deletedAt === null && doc.email.trim().toLowerCase() === email,
      );
    if (platformUser) {
      throw new GoogleOAuthDomainError(
        403,
        'AUTH.GOOGLE_PLATFORM_ACCOUNT_FORBIDDEN',
        'Platform accounts cannot sign in via Seller Google OAuth.',
        'auth.googlePlatformAccountForbidden',
      );
    }
  }

  private async resolveWorkspaceFilter(
    persistence: ContentPersistence,
    workspaceSlug: string | undefined,
  ): Promise<Set<string> | null> {
    const slug = workspaceSlug?.trim().toLowerCase() ?? '';
    if (slug.length === 0) return null;
    const tenants = await persistence
      .collection(COLLECTIONS.TENANTS)
      .findMany(
        (doc) =>
          doc.deletedAt === null && doc.slug.trim().toLowerCase() === slug,
      );
    if (tenants.length === 0) {
      throw new GoogleOAuthDomainError(
        409,
        'AUTH.WORKSPACE_REQUIRED',
        'Unknown workspaceSlug. Provide the workspace this account belongs to.',
        'auth.workspaceRequired',
      );
    }
    return new Set(tenants.map((doc) => doc.id));
  }

  private async assertAccountUsable(
    user: UserDoc,
    tenant: TenantDoc | null,
  ): Promise<TenantDoc> {
    if (user.status === 'LOCKED') {
      throw this.accountSuspended();
    }
    if (
      tenant === null ||
      tenant.deletedAt !== null ||
      tenant.status !== 'ACTIVE'
    ) {
      throw this.accountSuspended();
    }
    if (await this.suspensionCheck.isTenantBlacklisted(tenant.id)) {
      throw this.accountSuspended();
    }
    return tenant;
  }

  private accountSuspended(): GoogleOAuthDomainError {
    return new GoogleOAuthDomainError(
      403,
      'AUTH.ACCOUNT_SUSPENDED',
      'This account or workspace is suspended.',
      'auth.accountSuspended',
    );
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
    if (!email.includes('@')) {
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

    return identity;
  }

  private async buildProfile(
    persistence: ContentPersistence,
    user: UserDoc,
    tenant: TenantDoc,
  ): Promise<AuthProfile> {
    const userRoles = await persistence
      .collection(COLLECTIONS.USER_ROLES)
      .findMany(
        (doc) => doc.userId === user.id && doc.tenantId === user.tenantId,
      );
    const roleIds = new Set(userRoles.map((doc) => doc.roleId));
    const roles = await persistence
      .collection(COLLECTIONS.ROLES)
      .findMany((doc) => doc.deletedAt === null && roleIds.has(doc.id));

    return {
      userId: user.id,
      tenantId: user.tenantId,
      actorScope: 'TENANT',
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      avatarUrl: user.avatarUrl,
      roles: roles.map((role) => role.code),
      permissions: [...new Set(roles.flatMap((role) => [...role.permissions]))],
      warehouseIds: [],
      serviceStatus: tenant.serviceStatus,
      googleSubLinked: Boolean(user.googleSub),
      version: user.version,
    };
  }

  private outboxEvent(
    tenantId: string,
    userId: string,
    type: OutboxEventDoc['type'],
    nowIso: string,
  ): OutboxEventDoc {
    return {
      id: newDocumentId(),
      tenantId,
      aggregateType: 'user',
      aggregateId: userId,
      type,
      payloadJson: JSON.stringify({
        userId,
        tenantId,
        via: 'google',
      }),
      createdAt: nowIso,
    };
  }
}
