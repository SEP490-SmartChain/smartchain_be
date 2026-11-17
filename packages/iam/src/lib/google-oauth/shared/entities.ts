import 'reflect-metadata';

import { createHash, randomUUID } from 'node:crypto';

import { ApplicationError, type ApplicationErrorCategory } from '@orca/shared';

import type {
  ActorScope,
  AuthProfile,
  AuthRole,
} from '../../domain/auth.types';

export const COLLECTIONS = {
  TENANTS: 'tenants',
  TENANT_SETTINGS: 'tenant_settings',
  USERS: 'users',
  PLATFORM_USERS: 'platform_users',
  ROLES: 'roles',
  USER_ROLES: 'user_roles',
  USER_TOKENS: 'user_tokens',
  REFRESH_TOKENS: 'refresh_tokens',
  OUTBOX_EVENTS: 'outbox_events',
} as const;

export type CollectionName = (typeof COLLECTIONS)[keyof typeof COLLECTIONS];

export type TenantStatusLiteral = 'ACTIVE' | 'SUSPENDED';

export type SellerServiceStatusLiteral =
  | 'PENDING_ACTIVATION'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'CLOSED';

export type UserStatusLiteral = 'ACTIVE' | 'LOCKED' | 'PENDING';

export type UserTokenTypeLiteral =
  | 'EMAIL_VERIFY'
  | 'PASSWORD_RESET'
  | 'INVITATION';

export interface TenantDoc {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly status: TenantStatusLiteral;
  readonly serviceStatus: SellerServiceStatusLiteral;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface TenantSettingDoc {
  readonly id: string;
  readonly tenantId: string;
  readonly key: 'COMPANY_PHONE' | 'COMPANY_TAX_ID' | string;
  readonly value: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface UserDoc {
  readonly id: string;
  readonly tenantId: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly googleSub: string | null;
  readonly fullName: string;
  readonly phone: string | null;
  readonly avatarUrl: string | null;
  readonly status: UserStatusLiteral;
  readonly emailVerifiedAt: string | null;
  readonly lastLoginAt: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface PlatformUserDoc {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly fullName: string;
  readonly phone: string | null;
  readonly avatarUrl: string | null;
  readonly status: UserStatusLiteral;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface RoleDoc {
  readonly id: string;
  readonly code: AuthRole;
  readonly name: string;
  readonly description: string | null;
  readonly permissions: readonly string[];
  readonly deletedAt: string | null;
}

export interface UserRoleDoc {
  readonly id: string;
  readonly userId: string;
  readonly roleId: string;
  readonly tenantId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UserTokenDoc {
  readonly id: string;
  readonly userId: string | null;
  readonly tenantId: string | null;
  readonly platformUserId: string | null;
  readonly type: UserTokenTypeLiteral;
  readonly tokenHash: string;
  readonly expiresAt: string;
  readonly usedAt: string | null;
  readonly rawToken: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RefreshTokenDoc {
  readonly id: string;
  readonly userId: string | null;
  readonly tenantId: string | null;
  readonly platformUserId: string | null;
  readonly tokenHash: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
  readonly rememberSession: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OutboxEventDoc {
  readonly id: string;
  readonly tenantId: string | null;
  readonly aggregateType: 'user' | 'tenant';
  readonly aggregateId: string;
  readonly type:
    | 'user.google_linked'
    | 'user.invitation_accepted_via_google'
    | 'user.google_business_registered';
  readonly payloadJson: string;
  readonly createdAt: string;
}

export interface CollectionMap {
  [COLLECTIONS.TENANTS]: TenantDoc;
  [COLLECTIONS.TENANT_SETTINGS]: TenantSettingDoc;
  [COLLECTIONS.USERS]: UserDoc;
  [COLLECTIONS.PLATFORM_USERS]: PlatformUserDoc;
  [COLLECTIONS.ROLES]: RoleDoc;
  [COLLECTIONS.USER_ROLES]: UserRoleDoc;
  [COLLECTIONS.USER_TOKENS]: UserTokenDoc;
  [COLLECTIONS.REFRESH_TOKENS]: RefreshTokenDoc;
  [COLLECTIONS.OUTBOX_EVENTS]: OutboxEventDoc;
}

export interface CollectionPort<T> {
  findById(id: string): Promise<T | null>;
  findOne(predicate: (doc: T) => boolean): Promise<T | null>;
  findMany(predicate: (doc: T) => boolean): Promise<readonly T[]>;
  insert(doc: T): Promise<T>;
  update(id: string, updater: (current: T) => T): Promise<T>;
  updateMany(
    predicate: (doc: T) => boolean,
    updater: (current: T) => T,
  ): Promise<number>;
}

/**
 * RLS identity used before/while a Google session exists. PostgreSQL policies
 * require `app.login_email`, `app.login_google_sub`, `app.current_tenant` and
 * `app.seller_user` to see the rows involved in login/linking.
 */
export interface PersistenceLoginIdentity {
  readonly email?: string;
  readonly googleSub?: string;
  readonly tenantId?: string;
  readonly sellerUserId?: string;
  readonly taxId?: string;
}

export interface ContentPersistence {
  collection<K extends keyof CollectionMap>(
    name: K,
  ): CollectionPort<CollectionMap[K]>;
  runInTransaction<R>(
    lockKey: string,
    fn: (tx: ContentPersistence) => Promise<R>,
  ): Promise<R>;
  forLoginIdentity?(identity: PersistenceLoginIdentity): ContentPersistence;
}

export interface TenantActorPrincipal {
  readonly userId: string;
  readonly tenantId: string | null;
  readonly actorScope: ActorScope;
  readonly email: string;
  readonly roles: readonly AuthRole[];
}

export interface VerifiedGoogleIdentity {
  readonly googleSub: string;
  readonly email: string;
  readonly emailVerified: true;
  readonly fullName: string;
  readonly avatarUrl: string | null;
}

export interface GoogleOnboardingClaims {
  readonly googleSub: string;
  readonly email: string;
  readonly fullName: string;
  readonly avatarUrl: string | null;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export interface GooglePublicConfigDto {
  readonly enabled: boolean;
  readonly clientId: string | null;
}

export interface GoogleLoginDto {
  readonly idToken: string;
  readonly workspaceSlug?: string;
  readonly rememberSession?: boolean;
}

export interface GoogleOnboardingProfileDto {
  readonly email: string;
  readonly fullName: string;
  readonly avatarUrl: string | null;
}

export type GoogleLoginOutcome =
  | {
      readonly status: 'AUTHENTICATED';
      readonly accessToken: string;
      readonly refreshToken: string;
      readonly refreshExpiresAt: Date;
      readonly rememberSession: boolean;
      readonly expiresIn: number;
      readonly user: AuthProfile;
    }
  | {
      readonly status: 'ONBOARDING_REQUIRED';
      readonly onboardingToken: string;
      readonly expiresIn: number;
      readonly googleProfile: GoogleOnboardingProfileDto;
    };

export interface RegisterGoogleBusinessDto {
  readonly onboardingToken: string;
  readonly fullName: string;
  readonly phone: string;
  readonly companyName: string;
  readonly taxId?: string;
  readonly rememberSession?: boolean;
  readonly operationKey?: string;
}

export interface RegisterGoogleBusinessOutcome {
  readonly status: 'AUTHENTICATED';
  readonly tenantId: string;
  readonly tenantSlug: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly refreshExpiresAt: Date;
  readonly rememberSession: boolean;
  readonly expiresIn: number;
  readonly user: AuthProfile;
}

export interface GoogleLinkDto {
  readonly idToken: string;
  readonly expectedUserVersion?: number;
}

export interface GoogleLinkResponseDto {
  readonly userId: string;
  readonly tenantId: string;
  readonly email: string;
  readonly googleSubLinked: true;
  readonly linkedAt: string;
  readonly version: number;
}

export interface GoogleIdentityVerifierPort {
  verifyIdToken(idToken: string): Promise<VerifiedGoogleIdentity>;
  getPublicConfig(): GooglePublicConfigDto;
}

export interface GoogleOnboardingTokenPort {
  issue(claims: Omit<GoogleOnboardingClaims, 'issuedAt' | 'expiresAt'>): string;
  verify(token: string): GoogleOnboardingClaims;
}

export interface TenantSuspensionCheckPort {
  isTenantBlacklisted(tenantId: string): Promise<boolean>;
}

/**
 * HTTP status → `ApplicationErrorCategory` mapping used at the transport
 * boundary. `HttpExceptionFilter` maps categories to status codes and only
 * honours `ApplicationError` instances/duck-types; without this inheritance
 * every 4xx Google OAuth error surfaced as a 500.
 */
const GOOGLE_OAUTH_ERROR_CATEGORY: Readonly<
  Record<number, ApplicationErrorCategory>
> = {
  400: 'VALIDATION',
  401: 'AUTHENTICATION',
  403: 'AUTHORIZATION',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  422: 'BUSINESS_RULE',
  429: 'RATE_LIMIT',
  503: 'DEPENDENCY_UNAVAILABLE',
};

export function googleOAuthErrorCategory(
  statusCode: number,
): ApplicationErrorCategory {
  return GOOGLE_OAUTH_ERROR_CATEGORY[statusCode] ?? 'UNEXPECTED';
}

/**
 * Domain error that is also an `ApplicationError`, so the API exception filter
 * preserves the intended 400/401/403/409 status, code and messageKey.
 */
export class GoogleOAuthDomainError extends ApplicationError {
  readonly statusCode: number;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    messageKey = 'auth.googleError',
  ) {
    super({
      category: googleOAuthErrorCategory(statusCode),
      code,
      message,
      messageKey,
    });
    this.statusCode = statusCode;
  }
}

export function newDocumentId(): string {
  return randomUUID();
}

export function contentHash(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function createdFields(nowIso: string) {
  return { createdAt: nowIso, updatedAt: nowIso, version: 1 } as const;
}

export function revisionedFields(currentVersion: number, nowIso: string) {
  return { version: currentVersion + 1, updatedAt: nowIso } as const;
}

export function assertRevision(
  actualVersion: number,
  expectedVersion?: number,
): void {
  if (expectedVersion !== undefined && actualVersion !== expectedVersion) {
    throw new GoogleOAuthDomainError(
      409,
      'AUTH.VERSION_CONFLICT',
      `Version conflict: expected ${expectedVersion}, actual ${actualVersion}`,
      'common.versionConflict',
    );
  }
}

export function generateWorkspaceSlug(companyName: string): string {
  const slug = companyName
    .toLowerCase()
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'workspace';
}

export function sanitizeGoogleAvatarUrl(
  rawUrl: string | null | undefined,
): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol === 'https:' &&
      parsed.hostname.length > 0 &&
      parsed.username.length === 0 &&
      parsed.password.length === 0
    ) {
      return rawUrl;
    }
  } catch {
    return null;
  }
  return null;
}

export function assertTenantUserScope(
  actor: TenantActorPrincipal,
): asserts actor is TenantActorPrincipal & { readonly tenantId: string } {
  if (actor.actorScope !== 'TENANT' || !actor.tenantId) {
    throw new GoogleOAuthDomainError(
      403,
      'AUTH.GOOGLE_PLATFORM_ACCOUNT_FORBIDDEN',
      'Platform accounts cannot use the tenant Google OAuth portal.',
      'auth.googlePlatformAccountForbidden',
    );
  }
}
