import {
  COLLECTIONS,
  type ContentPersistence,
  type PlatformUserDoc,
  type RoleDoc,
  type TenantActorPrincipal,
  type TenantDoc,
  type UserDoc,
  type UserRoleDoc,
  type UserTokenDoc,
  type VerifiedGoogleIdentity,
  contentHash,
} from './entities';

export const CANONICAL_GOOGLE_IDS = {
  TENANT_ID: '00000100-0000-4000-8000-000000000101',
  SECOND_TENANT_ID: '00000100-0000-4000-8000-000000000102',
  OWNER_USER_ID: '00000200-0000-4000-8000-000000000101',
  PENDING_STAFF_USER_ID: '00000200-0000-4000-8000-000000000102',
  PLATFORM_ADMIN_ID: '00000200-0000-4000-8000-000000000199',
  ROLE_SELLER_OWNER_ID: '00000300-0000-4000-8000-000000000101',
  ROLE_SELLER_STAFF_ID: '00000300-0000-4000-8000-000000000102',
  INVITATION_TOKEN_ID: '00000600-0000-4000-8000-000000000101',
  GOOGLE_SUB_OWNER: 'google-oauth2|109876543210000000001',
  GOOGLE_SUB_STAFF: 'google-oauth2|109876543210000000002',
  GOOGLE_SUB_NEW_USER: 'google-oauth2|109876543210000000003',
} as const;

export function makeCanonicalTenant(overrides?: Partial<TenantDoc>): TenantDoc {
  return {
    id: CANONICAL_GOOGLE_IDS.TENANT_ID,
    name: 'Công ty TNHH Thời Trang ORCA',
    slug: 'cong-ty-tnhh-thoi-trang-orca',
    status: 'ACTIVE',
    serviceStatus: 'ACTIVE',
    createdAt: '2026-11-10T08:00:00.000Z',
    updatedAt: '2026-11-10T08:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

export function makeCanonicalRole(overrides?: Partial<RoleDoc>): RoleDoc {
  return {
    id: CANONICAL_GOOGLE_IDS.ROLE_SELLER_OWNER_ID,
    code: 'SELLER_OWNER',
    name: 'Seller Owner',
    description: 'The owner of a seller tenant workspace',
    permissions: ['orders.read', 'orders.create', 'staff.read', 'staff.create'],
    deletedAt: null,
    ...overrides,
  };
}

export function makeCanonicalUser(overrides?: Partial<UserDoc>): UserDoc {
  return {
    id: CANONICAL_GOOGLE_IDS.OWNER_USER_ID,
    tenantId: CANONICAL_GOOGLE_IDS.TENANT_ID,
    email: 'owner@orcafashion.vn',
    passwordHash: '$argon2id$v=19$m=65536,t=3,p=4$canonicalhash',
    googleSub: null,
    fullName: 'Nguyễn Văn Chủ Shop',
    phone: '0901234567',
    avatarUrl: null,
    status: 'ACTIVE',
    emailVerifiedAt: '2026-11-10T08:00:00.000Z',
    lastLoginAt: '2026-11-14T08:00:00.000Z',
    version: 1,
    createdAt: '2026-11-10T08:00:00.000Z',
    updatedAt: '2026-11-10T08:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

export function makeCanonicalPendingStaffUser(
  overrides?: Partial<UserDoc>,
): UserDoc {
  return makeCanonicalUser({
    id: CANONICAL_GOOGLE_IDS.PENDING_STAFF_USER_ID,
    email: 'staff.invited@orcafashion.vn',
    passwordHash: '',
    googleSub: null,
    fullName: 'Trần Thị Nhân Viên',
    phone: null,
    avatarUrl: null,
    status: 'PENDING',
    emailVerifiedAt: null,
    lastLoginAt: null,
    ...overrides,
  });
}

export function makeCanonicalPlatformUser(
  overrides?: Partial<PlatformUserDoc>,
): PlatformUserDoc {
  return {
    id: CANONICAL_GOOGLE_IDS.PLATFORM_ADMIN_ID,
    email: 'admin@orca-platform.vn',
    passwordHash: '$argon2id$v=19$m=65536,t=3,p=4$platformhash',
    fullName: 'Quản Trị Viên ORCA',
    phone: '0909999999',
    avatarUrl: null,
    status: 'ACTIVE',
    createdAt: '2026-11-01T08:00:00.000Z',
    updatedAt: '2026-11-01T08:00:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

export function makeCanonicalVerifiedGoogleIdentity(
  overrides?: Partial<VerifiedGoogleIdentity>,
): VerifiedGoogleIdentity {
  return {
    googleSub: CANONICAL_GOOGLE_IDS.GOOGLE_SUB_OWNER,
    email: 'owner@orcafashion.vn',
    emailVerified: true,
    fullName: 'Nguyễn Văn Chủ Shop',
    avatarUrl: 'https://lh3.googleusercontent.com/a/orca-owner-avatar',
    ...overrides,
  };
}

export function makeCanonicalTenantActor(
  overrides?: Partial<TenantActorPrincipal>,
): TenantActorPrincipal {
  return {
    userId: CANONICAL_GOOGLE_IDS.OWNER_USER_ID,
    tenantId: CANONICAL_GOOGLE_IDS.TENANT_ID,
    actorScope: 'TENANT',
    email: 'owner@orcafashion.vn',
    roles: ['SELLER_OWNER'],
    ...overrides,
  };
}

export async function seedCanonicalGoogleAuthScenario(
  persistence: ContentPersistence,
): Promise<{
  tenant: TenantDoc;
  ownerRole: RoleDoc;
  staffRole: RoleDoc;
  ownerUser: UserDoc;
  pendingStaffUser: UserDoc;
  invitationToken: UserTokenDoc;
  platformUser: PlatformUserDoc;
}> {
  const tenant = makeCanonicalTenant();
  await persistence.collection(COLLECTIONS.TENANTS).insert(tenant);

  const ownerRole = makeCanonicalRole();
  const staffRole = makeCanonicalRole({
    id: CANONICAL_GOOGLE_IDS.ROLE_SELLER_STAFF_ID,
    code: 'SELLER_STAFF',
    name: 'Seller Staff',
    permissions: ['orders.read', 'orders.create'],
  });
  await persistence.collection(COLLECTIONS.ROLES).insert(ownerRole);
  await persistence.collection(COLLECTIONS.ROLES).insert(staffRole);

  const ownerUser = makeCanonicalUser();
  const pendingStaffUser = makeCanonicalPendingStaffUser();
  await persistence.collection(COLLECTIONS.USERS).insert(ownerUser);
  await persistence.collection(COLLECTIONS.USERS).insert(pendingStaffUser);

  const ownerUserRole: UserRoleDoc = {
    id: `${ownerUser.id}:${ownerRole.id}`,
    userId: ownerUser.id,
    roleId: ownerRole.id,
    tenantId: tenant.id,
    createdAt: tenant.createdAt,
    updatedAt: tenant.updatedAt,
  };
  const staffUserRole: UserRoleDoc = {
    id: `${pendingStaffUser.id}:${staffRole.id}`,
    userId: pendingStaffUser.id,
    roleId: staffRole.id,
    tenantId: tenant.id,
    createdAt: tenant.createdAt,
    updatedAt: tenant.updatedAt,
  };
  await persistence.collection(COLLECTIONS.USER_ROLES).insert(ownerUserRole);
  await persistence.collection(COLLECTIONS.USER_ROLES).insert(staffUserRole);

  const rawInvite = `${tenant.id}.invite-raw-secret`;
  const invitationToken: UserTokenDoc = {
    id: CANONICAL_GOOGLE_IDS.INVITATION_TOKEN_ID,
    userId: pendingStaffUser.id,
    tenantId: tenant.id,
    platformUserId: null,
    type: 'INVITATION',
    tokenHash: contentHash(rawInvite),
    expiresAt: '2026-11-17T14:00:00.000Z',
    usedAt: null,
    rawToken: null,
    createdAt: '2026-11-15T08:00:00.000Z',
    updatedAt: '2026-11-15T08:00:00.000Z',
  };
  await persistence.collection(COLLECTIONS.USER_TOKENS).insert(invitationToken);

  const platformUser = makeCanonicalPlatformUser();
  await persistence.collection(COLLECTIONS.PLATFORM_USERS).insert(platformUser);

  return {
    tenant,
    ownerRole,
    staffRole,
    ownerUser,
    pendingStaffUser,
    invitationToken,
    platformUser,
  };
}
