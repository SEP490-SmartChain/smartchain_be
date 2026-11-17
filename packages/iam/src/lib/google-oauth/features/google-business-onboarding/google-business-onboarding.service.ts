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
  createdFields,
  generateWorkspaceSlug,
  newDocumentId,
  sanitizeGoogleAvatarUrl,
  type ContentPersistence,
  type GoogleIdentityVerifierPort,
  type GoogleOAuthClockPort,
  type GoogleOnboardingTokenPort,
  type OutboxEventDoc,
  type RefreshTokenDoc,
  type RegisterGoogleBusinessDto,
  type RegisterGoogleBusinessOutcome,
  type RoleDoc,
  type TenantDoc,
  type TenantSettingDoc,
  type TenantSuspensionCheckPort,
  type UserDoc,
  type UserRoleDoc,
} from '../../shared';
import {
  C05_SESSION_MINTER,
  createOpaqueBusinessSessionMinter,
  hashGoogleRefreshToken,
  type GoogleSessionMinterPort,
} from './session-minter';

const VN_PHONE_REGEX = /^(0|\+84)[35789][0-9]{8}$/;
const VN_TAX_ID_REGEX = /^\d{10}(-\d{3})?$/;

const SELLER_OWNER_PERMISSIONS: readonly string[] = [
  'orders.read',
  'orders.create',
  'staff.read',
  'staff.create',
];

interface NormalizedBusinessInput {
  readonly fullName: string;
  readonly phone: string;
  readonly companyName: string;
  readonly taxId: string | null;
}

/**
 * C05 — complete a Google onboarding session into a seller workspace.
 *
 * The onboarding token proves Google already verified `email` + `googleSub`;
 * no password is ever collected or stored (`passwordHash: ''`). Uniqueness of
 * email / googleSub / workspace slug / tax id is enforced inside a locked
 * transaction, and the created user is logged in immediately.
 */
@Injectable()
export class GoogleBusinessOnboardingService {
  private readonly minter: GoogleSessionMinterPort;

  constructor(
    @Inject(GOOGLE_PERSISTENCE_TOKEN)
    private readonly persistence: ContentPersistence,
    @Inject(GOOGLE_CLOCK_TOKEN)
    private readonly clock: GoogleOAuthClockPort,
    @Inject(GOOGLE_IDENTITY_VERIFIER_TOKEN)
    private readonly _verifier: GoogleIdentityVerifierPort,
    @Inject(GOOGLE_ONBOARDING_TOKEN_PORT)
    private readonly onboardingTokens: GoogleOnboardingTokenPort,
    @Inject(TENANT_SUSPENSION_CHECK_PORT)
    private readonly _suspensionCheck: TenantSuspensionCheckPort,
    @Optional()
    @Inject(C05_SESSION_MINTER)
    minter?: GoogleSessionMinterPort,
  ) {
    this.minter = minter ?? createOpaqueBusinessSessionMinter();
  }

  async registerGoogleBusiness(
    input: RegisterGoogleBusinessDto,
  ): Promise<RegisterGoogleBusinessOutcome> {
    if (!input || typeof input !== 'object') {
      throw new GoogleOAuthDomainError(
        400,
        'AUTH.INVALID_GOOGLE_PAYLOAD',
        'Invalid Google business registration payload.',
        'auth.invalidGooglePayload',
      );
    }
    const rawOnboardingToken =
      typeof input.onboardingToken === 'string' ? input.onboardingToken : '';
    const claims = this.onboardingTokens.verify(rawOnboardingToken);
    const normalized = this.normalize(input);
    const email = claims.email.trim().toLowerCase();
    if (!email.includes('@')) {
      throw new GoogleOAuthDomainError(
        400,
        'AUTH.INVALID_GOOGLE_PAYLOAD',
        'Google onboarding session does not carry a usable email.',
        'auth.invalidGooglePayload',
      );
    }
    if (claims.googleSub.trim().length === 0) {
      throw new GoogleOAuthDomainError(
        400,
        'AUTH.INVALID_GOOGLE_PAYLOAD',
        'Google onboarding session does not carry a subject identifier.',
        'auth.invalidGooglePayload',
      );
    }

    const now = this.clock.now();
    const nowIso = this.clock.nowIso();
    const rememberSession = Boolean(input.rememberSession);
    const sessionId = newDocumentId();
    const scopedPersistence = this.persistence.forLoginIdentity
      ? this.persistence.forLoginIdentity({
          email,
          googleSub: claims.googleSub.trim(),
          ...(normalized.taxId ? { taxId: normalized.taxId } : {}),
        })
      : this.persistence;

    const created = await scopedPersistence.runInTransaction(
      `reg:${email}`,
      async (tx) => {
        await this.assertEmailAvailable(tx, email, claims.googleSub);
        const slug = generateWorkspaceSlug(normalized.companyName);
        const existingTenant = await tx
          .collection(COLLECTIONS.TENANTS)
          .findOne((doc) => doc.deletedAt === null && doc.slug === slug);
        if (existingTenant) {
          throw new GoogleOAuthDomainError(
            409,
            'AUTH.COMPANY_NAME_ALREADY_TAKEN',
            'A workspace with this company name already exists.',
            'auth.companyNameAlreadyTaken',
          );
        }
        if (normalized.taxId) {
          await this.assertTaxIdAvailable(tx, normalized.taxId);
        }

        const tenant: TenantDoc = {
          id: newDocumentId(),
          name: normalized.companyName,
          slug,
          status: 'ACTIVE',
          serviceStatus: 'PENDING_ACTIVATION',
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null,
        };
        await tx.collection(COLLECTIONS.TENANTS).insert(tenant);

        await tx
          .collection(COLLECTIONS.TENANT_SETTINGS)
          .insert(
            this.tenantSetting(
              tenant.id,
              'COMPANY_PHONE',
              normalized.phone,
              nowIso,
            ),
          );
        if (normalized.taxId) {
          await tx
            .collection(COLLECTIONS.TENANT_SETTINGS)
            .insert(
              this.tenantSetting(
                tenant.id,
                'COMPANY_TAX_ID',
                normalized.taxId,
                nowIso,
              ),
            );
        }

        const ownerRole = await this.ensureSellerOwnerRole(tx);

        const user: UserDoc = {
          id: newDocumentId(),
          tenantId: tenant.id,
          email,
          passwordHash: '',
          googleSub: claims.googleSub,
          fullName: normalized.fullName,
          phone: normalized.phone,
          avatarUrl: sanitizeGoogleAvatarUrl(claims.avatarUrl),
          status: 'ACTIVE',
          emailVerifiedAt: nowIso,
          lastLoginAt: nowIso,
          ...createdFields(nowIso),
          deletedAt: null,
        };
        await tx.collection(COLLECTIONS.USERS).insert(user);

        const userRole: UserRoleDoc = {
          id: newDocumentId(),
          userId: user.id,
          roleId: ownerRole.id,
          tenantId: tenant.id,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        await tx.collection(COLLECTIONS.USER_ROLES).insert(userRole);

        const session = this.minter.mint({
          userId: user.id,
          tenantId: tenant.id,
          sessionId,
          rememberSession,
          now,
        });
        const refreshTokenDoc: RefreshTokenDoc = {
          id: sessionId,
          userId: user.id,
          tenantId: tenant.id,
          platformUserId: null,
          tokenHash: hashGoogleRefreshToken(session.refreshToken),
          expiresAt: session.refreshExpiresAt.toISOString(),
          revokedAt: null,
          rememberSession,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        await tx.collection(COLLECTIONS.REFRESH_TOKENS).insert(refreshTokenDoc);

        await tx
          .collection(COLLECTIONS.OUTBOX_EVENTS)
          .insert(this.outboxEvent(tenant.id, user.id, nowIso));

        return { tenant, user, ownerRole, session };
      },
    );

    const profile = this.buildProfile(
      created.user,
      created.tenant,
      created.ownerRole,
    );

    return {
      status: 'AUTHENTICATED',
      tenantId: created.tenant.id,
      tenantSlug: created.tenant.slug,
      accessToken: created.session.accessToken,
      refreshToken: created.session.refreshToken,
      refreshExpiresAt: created.session.refreshExpiresAt,
      rememberSession,
      expiresIn: ACCESS_TTL_SECONDS,
      user: profile,
    };
  }

  private normalize(input: RegisterGoogleBusinessDto): NormalizedBusinessInput {
    if (
      typeof input.fullName !== 'string' ||
      typeof input.phone !== 'string' ||
      typeof input.companyName !== 'string' ||
      (input.taxId !== undefined &&
        input.taxId !== null &&
        typeof input.taxId !== 'string')
    ) {
      throw new GoogleOAuthDomainError(
        400,
        'AUTH.INVALID_GOOGLE_PAYLOAD',
        'Invalid Google business registration payload.',
        'auth.invalidGooglePayload',
      );
    }
    const fullName = input.fullName.trim();
    const phone = input.phone.trim();
    const companyName = input.companyName.trim();
    const taxId = typeof input.taxId === 'string' ? input.taxId.trim() : '';

    if (
      fullName.length < 2 ||
      fullName.length > 100 ||
      companyName.length < 2 ||
      companyName.length > 150 ||
      !VN_PHONE_REGEX.test(phone) ||
      (taxId.length > 0 && !VN_TAX_ID_REGEX.test(taxId))
    ) {
      throw new GoogleOAuthDomainError(
        400,
        'AUTH.INVALID_GOOGLE_PAYLOAD',
        'Invalid Google business registration payload.',
        'auth.invalidGooglePayload',
      );
    }

    return {
      fullName,
      phone,
      companyName,
      taxId: taxId.length > 0 ? taxId : null,
    };
  }

  private async assertEmailAvailable(
    tx: ContentPersistence,
    email: string,
    googleSub: string,
  ): Promise<void> {
    const existingUser = await tx
      .collection(COLLECTIONS.USERS)
      .findOne(
        (doc) =>
          doc.deletedAt === null && doc.email.trim().toLowerCase() === email,
      );
    const existingPlatformUser = await tx
      .collection(COLLECTIONS.PLATFORM_USERS)
      .findOne(
        (doc) =>
          doc.deletedAt === null && doc.email.trim().toLowerCase() === email,
      );
    const existingSub = await tx
      .collection(COLLECTIONS.USERS)
      .findOne(
        (doc) =>
          doc.deletedAt === null &&
          doc.googleSub !== null &&
          doc.googleSub === googleSub,
      );

    if (existingUser || existingPlatformUser || existingSub) {
      throw new GoogleOAuthDomainError(
        409,
        'AUTH.EMAIL_ALREADY_TAKEN',
        'This email or Google identity is already registered.',
        'auth.emailAlreadyTaken',
      );
    }
  }

  private async assertTaxIdAvailable(
    tx: ContentPersistence,
    taxId: string,
  ): Promise<void> {
    const settings = await tx
      .collection(COLLECTIONS.TENANT_SETTINGS)
      .findMany(
        (doc) =>
          doc.deletedAt === null &&
          doc.key === 'COMPANY_TAX_ID' &&
          doc.value.trim() === taxId,
      );
    for (const setting of settings) {
      const tenant = await tx
        .collection(COLLECTIONS.TENANTS)
        .findById(setting.tenantId);
      if (tenant && tenant.deletedAt === null && tenant.status === 'ACTIVE') {
        throw new GoogleOAuthDomainError(
          409,
          'AUTH.TAX_ID_ALREADY_TAKEN',
          'This tax id is already registered to an active workspace.',
          'auth.taxIdAlreadyTaken',
        );
      }
    }
  }

  private async ensureSellerOwnerRole(
    tx: ContentPersistence,
  ): Promise<RoleDoc> {
    const existing = await tx
      .collection(COLLECTIONS.ROLES)
      .findOne((doc) => doc.deletedAt === null && doc.code === 'SELLER_OWNER');
    if (existing) return existing;
    const role: RoleDoc = {
      id: newDocumentId(),
      code: 'SELLER_OWNER',
      name: 'Seller Owner',
      description: 'The owner of a seller tenant workspace',
      permissions: SELLER_OWNER_PERMISSIONS,
      deletedAt: null,
    };
    await tx.collection(COLLECTIONS.ROLES).insert(role);
    return role;
  }

  private tenantSetting(
    tenantId: string,
    key: TenantSettingDoc['key'],
    value: string,
    nowIso: string,
  ): TenantSettingDoc {
    return {
      id: newDocumentId(),
      tenantId,
      key,
      value,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
    };
  }

  private buildProfile(
    user: UserDoc,
    tenant: TenantDoc,
    role: RoleDoc,
  ): AuthProfile {
    return {
      userId: user.id,
      tenantId: tenant.id,
      actorScope: 'TENANT',
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      avatarUrl: user.avatarUrl,
      roles: [role.code],
      permissions: [...new Set(role.permissions)],
      warehouseIds: [],
      serviceStatus: tenant.serviceStatus,
      googleSubLinked: Boolean(user.googleSub),
      version: user.version,
    };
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
      type: 'user.google_business_registered',
      payloadJson: JSON.stringify({
        userId,
        tenantId,
        via: 'google',
      }),
      createdAt: nowIso,
    };
  }
}
