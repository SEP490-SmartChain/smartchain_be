import { describe, expect, it } from '@jest/globals';

import { ApplicationError } from '@orca/shared';

import {
  COLLECTIONS,
  type ContentPersistence,
  type GoogleOAuthClockPort,
  GoogleOAuthDomainError,
  InMemoryGoogleOAuthPersistence,
  assertRevision,
  assertTenantUserScope,
  contentHash,
  createdFields,
  googleOAuthErrorCategory,
  createTestApp,
  generateWorkspaceSlug,
  makeCanonicalPlatformUser,
  makeCanonicalTenant,
  makeCanonicalTenantActor,
  makeCanonicalUser,
  newDocumentId,
  revisionedFields,
  sanitizeGoogleAvatarUrl,
  seedCanonicalGoogleAuthScenario,
} from '../../src/lib/google-oauth/shared';

class DummyProvider {
  constructor(
    readonly persistence: ContentPersistence,
    readonly clock: GoogleOAuthClockPort,
  ) {}

  ping(): string {
    return `pong:${this.clock.nowIso()}`;
  }
}

class DummyController {
  constructor(readonly provider: DummyProvider) {}

  ping(): string {
    return this.provider.ping();
  }
}

describe('Google OAuth canonical field helpers', () => {
  it('creates deterministic document ids and content hashes', () => {
    expect(newDocumentId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(contentHash({ a: 1 })).toBe(contentHash({ a: 1 }));
    expect(contentHash({ a: 1 })).not.toBe(contentHash({ a: 2 }));
  });

  it('stamps created and revisioned fields', () => {
    const now = '2026-11-15T14:00:00.000Z';
    expect(createdFields(now)).toEqual({
      createdAt: now,
      updatedAt: now,
      version: 1,
    });
    expect(revisionedFields(3, now)).toEqual({
      version: 4,
      updatedAt: now,
    });
  });

  it('rejects stale revisions with a 409 domain error', () => {
    expect(() => assertRevision(2, 2)).not.toThrow();
    expect(() => assertRevision(2, undefined)).not.toThrow();
    let caught: unknown;
    try {
      assertRevision(2, 1);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(GoogleOAuthDomainError);
    const domainError = caught as GoogleOAuthDomainError;
    expect(domainError.statusCode).toBe(409);
    expect(domainError.code).toBe('AUTH.VERSION_CONFLICT');
    expect(domainError.messageKey).toBe('common.versionConflict');
  });

  it('maps HTTP statuses to ApplicationError categories', () => {
    expect(googleOAuthErrorCategory(400)).toBe('VALIDATION');
    expect(googleOAuthErrorCategory(401)).toBe('AUTHENTICATION');
    expect(googleOAuthErrorCategory(403)).toBe('AUTHORIZATION');
    expect(googleOAuthErrorCategory(404)).toBe('NOT_FOUND');
    expect(googleOAuthErrorCategory(409)).toBe('CONFLICT');
    expect(googleOAuthErrorCategory(422)).toBe('BUSINESS_RULE');
    expect(googleOAuthErrorCategory(429)).toBe('RATE_LIMIT');
    expect(googleOAuthErrorCategory(503)).toBe('DEPENDENCY_UNAVAILABLE');
    expect(googleOAuthErrorCategory(500)).toBe('UNEXPECTED');
  });

  it('is an ApplicationError so HttpExceptionFilter keeps the 4xx status', () => {
    const error = new GoogleOAuthDomainError(
      409,
      'AUTH.GOOGLE_IDENTITY_CONFLICT',
      'conflict',
      'auth.googleIdentityConflict',
    );
    expect(error).toBeInstanceOf(ApplicationError);
    expect(error).toBeInstanceOf(GoogleOAuthDomainError);
    expect(error).toMatchObject({
      statusCode: 409,
      category: 'CONFLICT',
      code: 'AUTH.GOOGLE_IDENTITY_CONFLICT',
      messageKey: 'auth.googleIdentityConflict',
    });
  });

  it('only keeps credential-free https avatar URLs', () => {
    expect(
      sanitizeGoogleAvatarUrl('https://lh3.googleusercontent.com/a/avatar'),
    ).toBe('https://lh3.googleusercontent.com/a/avatar');
    expect(sanitizeGoogleAvatarUrl('http://insecure.example/a.png')).toBeNull();
    expect(
      sanitizeGoogleAvatarUrl('https://user:pass@example.com/a.png'),
    ).toBeNull();
    expect(sanitizeGoogleAvatarUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeGoogleAvatarUrl('not-a-url')).toBeNull();
    expect(sanitizeGoogleAvatarUrl(undefined)).toBeNull();
  });

  it('normalizes Vietnamese company names into a workspace slug', () => {
    expect(generateWorkspaceSlug('Công ty TNHH Thời Trang ORCA')).toBe(
      'cong-ty-tnhh-thoi-trang-orca',
    );
    expect(generateWorkspaceSlug('Đại Lý Áo Dài')).toBe('dai-ly-ao-dai');
    expect(generateWorkspaceSlug('   ')).toBe('workspace');
  });

  it('blocks non-tenant principals from the tenant Google portal', () => {
    const tenantActor = makeCanonicalTenantActor();
    expect(() => assertTenantUserScope(tenantActor)).not.toThrow();
    expect(tenantActor.tenantId).not.toBeNull();

    expect(() =>
      assertTenantUserScope(
        makeCanonicalTenantActor({ actorScope: 'PLATFORM' }),
      ),
    ).toThrow(GoogleOAuthDomainError);
    expect(() =>
      assertTenantUserScope(
        makeCanonicalTenantActor({ actorScope: 'PLATFORM', tenantId: null }),
      ),
    ).toThrow('Platform accounts cannot use the tenant Google OAuth portal.');
  });
});

describe('InMemoryGoogleOAuthPersistence', () => {
  it('supports collection CRUD and transaction rollback', async () => {
    const persistence = new InMemoryGoogleOAuthPersistence();
    const tenant = makeCanonicalTenant();
    await persistence.collection(COLLECTIONS.TENANTS).insert(tenant);

    expect(
      await persistence.collection(COLLECTIONS.TENANTS).findById(tenant.id),
    ).toEqual(tenant);
    expect(
      await persistence
        .collection(COLLECTIONS.TENANTS)
        .findOne((doc) => doc.slug === tenant.slug),
    ).toEqual(tenant);
    expect(
      await persistence.collection(COLLECTIONS.TENANTS).findMany(() => true),
    ).toHaveLength(1);

    const updated = await persistence
      .collection(COLLECTIONS.TENANTS)
      .update(tenant.id, (current) => ({ ...current, status: 'SUSPENDED' }));
    expect(updated.status).toBe('SUSPENDED');

    await expect(
      persistence.runInTransaction('rollback', async (tx) => {
        await tx.collection(COLLECTIONS.USERS).insert(makeCanonicalUser());
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(
      await persistence.collection(COLLECTIONS.USERS).findMany(() => true),
    ).toHaveLength(0);

    await persistence.runInTransaction('commit', async (tx) => {
      await tx.collection(COLLECTIONS.USERS).insert(makeCanonicalUser());
    });
    expect(
      await persistence.collection(COLLECTIONS.USERS).findMany(() => true),
    ).toHaveLength(1);
  });

  it('rejects duplicate ids with a 409 domain error', async () => {
    const persistence = new InMemoryGoogleOAuthPersistence();
    const platformUser = makeCanonicalPlatformUser();
    await persistence
      .collection(COLLECTIONS.PLATFORM_USERS)
      .insert(platformUser);
    await expect(
      persistence.collection(COLLECTIONS.PLATFORM_USERS).insert(platformUser),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTH.DUPLICATE_DOCUMENT_ID',
    });
  });

  it('seeds the canonical Google auth scenario', async () => {
    const persistence = new InMemoryGoogleOAuthPersistence();
    const scenario = await seedCanonicalGoogleAuthScenario(persistence);

    expect(scenario.ownerUser.googleSub).toBeNull();
    expect(scenario.pendingStaffUser.status).toBe('PENDING');
    expect(scenario.invitationToken.usedAt).toBeNull();
    expect(
      await persistence.collection(COLLECTIONS.USER_ROLES).findMany(() => true),
    ).toHaveLength(2);
    expect(
      await persistence
        .collection(COLLECTIONS.PLATFORM_USERS)
        .findMany(() => true),
    ).toHaveLength(1);
  });

  it('treats forLoginIdentity as a no-op in memory', async () => {
    const persistence = new InMemoryGoogleOAuthPersistence();
    const scoped = persistence.forLoginIdentity?.({
      email: 'owner@orcafashion.vn',
      googleSub: 'google-oauth2|1',
      tenantId: '00000100-0000-4000-8000-000000000101',
      sellerUserId: '00000200-0000-4000-8000-000000000101',
    });
    expect(scoped).toBe(persistence);
    await persistence.collection(COLLECTIONS.USERS).insert(makeCanonicalUser());
    expect(
      await scoped?.collection(COLLECTIONS.USERS).findMany(() => true),
    ).toHaveLength(1);
  });
});

describe('createTestApp harness', () => {
  it('builds providers/controllers and exposes fake ports', () => {
    const app = createTestApp({
      controllers: [DummyController],
      providers: [DummyProvider],
    });

    expect(app.get(DummyProvider)).toBeInstanceOf(DummyProvider);
    expect(app.get(DummyController).ping()).toBe(
      'pong:2026-11-15T14:00:00.000Z',
    );

    app.setNowIso('2026-12-01T09:30:00.000Z');
    expect(app.get(DummyController).ping()).toBe(
      'pong:2026-12-01T09:30:00.000Z',
    );
    expect(app.get(DummyProvider).persistence).toBe(app.persistence);
    expect(app.googleVerifier.getPublicConfig().enabled).toBe(true);
  });

  it('issues and verifies onboarding tokens with a 900s TTL', () => {
    const app = createTestApp({ controllers: [], providers: [] });
    const token = app.onboardingTokens.issue({
      googleSub: 'google-oauth2|1',
      email: 'new.seller@gmail.com',
      fullName: 'New Seller',
      avatarUrl: null,
    });
    const claims = app.onboardingTokens.verify(token);
    expect(claims.expiresAt - claims.issuedAt).toBe(900);
    expect(claims.email).toBe('new.seller@gmail.com');

    app.setNowIso('2026-11-15T14:15:00.000Z');
    expect(() => app.onboardingTokens.verify(token)).toThrow(
      'Google onboarding session has expired or is invalid.',
    );
  });

  it('rejects invalid Google ID tokens with 401', async () => {
    const app = createTestApp({ controllers: [], providers: [] });
    await expect(app.googleVerifier.verifyIdToken('')).rejects.toMatchObject({
      statusCode: 401,
      code: 'AUTH.GOOGLE_TOKEN_INVALID',
    });
  });
});
