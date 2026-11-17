import { describe, expect, it } from '@jest/globals';

import {
  CANONICAL_GOOGLE_IDS,
  COLLECTIONS,
  createTestApp,
  makeCanonicalPlatformUser,
  seedCanonicalGoogleAuthScenario,
  type CollectionMap,
  type ContentPersistence,
  type OutboxEventDoc,
  type TenantSettingDoc,
} from '../../src/lib/google-oauth/shared';
import {
  C05_CONTROLLERS,
  C05_PROVIDERS,
  GoogleBusinessOnboardingController,
  GoogleBusinessOnboardingService,
  type GoogleAuthResponsePort,
  type GoogleRefreshCookieOptions,
} from '../../src/lib/google-oauth/features/google-business-onboarding';

const NOW_ISO = '2026-11-15T14:00:00.000Z';
const NEW_EMAIL = 'new.seller@gmail.com';
const NEW_SUB = CANONICAL_GOOGLE_IDS.GOOGLE_SUB_NEW_USER;

function buildApp() {
  const app = createTestApp({
    controllers: C05_CONTROLLERS,
    providers: C05_PROVIDERS,
    nowIso: NOW_ISO,
  });
  return {
    app,
    controller: app.get(GoogleBusinessOnboardingController),
    service: app.get(GoogleBusinessOnboardingService),
  };
}

function captureResponse() {
  const cookies: Array<{
    name: string;
    value: string;
    options: GoogleRefreshCookieOptions;
  }> = [];
  const headers: Record<string, string> = {};
  const response: GoogleAuthResponsePort = {
    cookie(name, value, options) {
      cookies.push({ name, value, options });
    },
    setHeader(name, value) {
      headers[name] = value;
    },
  };
  return { response, cookies, headers };
}

function onboardingTokenFor(
  app: ReturnType<typeof buildApp>['app'],
  overrides: {
    email?: string;
    googleSub?: string;
    avatarUrl?: string | null;
  } = {},
) {
  return app.onboardingTokens.issue({
    googleSub: overrides.googleSub ?? NEW_SUB,
    email: overrides.email ?? NEW_EMAIL,
    fullName: 'Lê Thị Chủ Shop Mới',
    avatarUrl:
      overrides.avatarUrl === undefined
        ? 'https://lh3.googleusercontent.com/a/new-seller-avatar'
        : overrides.avatarUrl,
  });
}

const CANONICAL_INPUT = {
  fullName: 'Lê Thị Chủ Shop Mới',
  phone: '0901234567',
  companyName: 'Công Ty TNHH Thời Trang Mới',
  taxId: '0312345678',
} as const;

async function countCollection<K extends keyof CollectionMap>(
  persistence: ContentPersistence,
  name: K,
): Promise<number> {
  return (await persistence.collection(name).findMany(() => true)).length;
}

describe('C05 Google business onboarding', () => {
  it('creates tenant, owner user, settings and an authenticated session', async () => {
    const { app, controller } = buildApp();
    await seedCanonicalGoogleAuthScenario(app.persistence);
    const token = onboardingTokenFor(app);
    const { response, cookies, headers } = captureResponse();

    const body = await controller.register(
      { onboardingToken: token, ...CANONICAL_INPUT },
      response,
    );

    expect(body.status).toBe('AUTHENTICATED');
    expect(body.tenantSlug).toBe('cong-ty-tnhh-thoi-trang-moi');
    expect(body.expiresIn).toBe(900);
    expect(body.accessToken.length).toBeGreaterThan(10);
    expect(body.user).toMatchObject({
      tenantId: body.tenantId,
      actorScope: 'TENANT',
      email: NEW_EMAIL,
      fullName: 'Lê Thị Chủ Shop Mới',
      phone: '0901234567',
      avatarUrl: 'https://lh3.googleusercontent.com/a/new-seller-avatar',
      roles: ['SELLER_OWNER'],
      serviceStatus: 'PENDING_ACTIVATION',
      warehouseIds: [],
    });
    expect(body).not.toHaveProperty('refreshToken');
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatchObject({
      name: 'orca_refresh',
      options: { httpOnly: true, path: '/api/v1/auth', sameSite: 'strict' },
    });
    expect(headers['Cache-Control']).toBe('no-store');

    const tenant = await app.persistence
      .collection(COLLECTIONS.TENANTS)
      .findById(body.tenantId);
    expect(tenant).toMatchObject({
      name: 'Công Ty TNHH Thời Trang Mới',
      slug: 'cong-ty-tnhh-thoi-trang-moi',
      status: 'ACTIVE',
      serviceStatus: 'PENDING_ACTIVATION',
    });

    const user = await app.persistence
      .collection(COLLECTIONS.USERS)
      .findOne((doc) => doc.email === NEW_EMAIL);
    expect(user).toMatchObject({
      tenantId: body.tenantId,
      googleSub: NEW_SUB,
      passwordHash: '',
      status: 'ACTIVE',
      emailVerifiedAt: NOW_ISO,
      lastLoginAt: NOW_ISO,
      version: 1,
    });

    const roles = await app.persistence
      .collection(COLLECTIONS.ROLES)
      .findMany(() => true);
    expect(roles.filter((role) => role.code === 'SELLER_OWNER')).toHaveLength(
      1,
    );
    const userRoles = await app.persistence
      .collection(COLLECTIONS.USER_ROLES)
      .findMany((doc) => doc.userId === user?.id);
    expect(userRoles).toHaveLength(1);
    expect(userRoles[0]?.roleId).toBe(
      roles.find((role) => role.code === 'SELLER_OWNER')?.id,
    );

    const settings = await app.persistence
      .collection(COLLECTIONS.TENANT_SETTINGS)
      .findMany((doc) => doc.tenantId === body.tenantId);
    expect(settings.map((doc) => [doc.key, doc.value]).sort()).toEqual([
      ['COMPANY_PHONE', '0901234567'],
      ['COMPANY_TAX_ID', '0312345678'],
    ]);

    const events = await app.persistence
      .collection(COLLECTIONS.OUTBOX_EVENTS)
      .findMany(() => true);
    expect(events.map((event: OutboxEventDoc) => event.type)).toEqual([
      'user.google_business_registered',
    ]);

    const sessions = await app.persistence
      .collection(COLLECTIONS.REFRESH_TOKENS)
      .findMany((doc) => doc.userId === user?.id);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.tokenHash).not.toBe(cookies[0]?.value);
  });

  it('rejects an expired onboarding token with 401', async () => {
    const { app, service } = buildApp();
    const token = onboardingTokenFor(app);
    app.setNowIso('2026-11-15T14:16:00.000Z');

    await expect(
      service.registerGoogleBusiness({
        onboardingToken: token,
        ...CANONICAL_INPUT,
      }),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'AUTH.ONBOARDING_TOKEN_EXPIRED',
    });
  });

  it('rejects malformed business payloads with 400', async () => {
    const { app, service } = buildApp();
    const token = onboardingTokenFor(app);

    const invalidPayloads = [
      { ...CANONICAL_INPUT, phone: '0123456789' },
      { ...CANONICAL_INPUT, companyName: 'A' },
      { ...CANONICAL_INPUT, companyName: 'x'.repeat(151) },
      { ...CANONICAL_INPUT, fullName: 'A' },
      { ...CANONICAL_INPUT, fullName: 'x'.repeat(101) },
      { ...CANONICAL_INPUT, taxId: '0312345678-01' },
      { ...CANONICAL_INPUT, taxId: '123' },
    ];

    for (const payload of invalidPayloads) {
      await expect(
        service.registerGoogleBusiness({ onboardingToken: token, ...payload }),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'AUTH.INVALID_GOOGLE_PAYLOAD',
      });
    }
  });

  it('rejects an email that already belongs to a seller user', async () => {
    const { app, service } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    const token = onboardingTokenFor(app, {
      email: scenario.ownerUser.email,
      googleSub: 'google-oauth2|brand-new-subject',
    });

    await expect(
      service.registerGoogleBusiness({
        onboardingToken: token,
        ...CANONICAL_INPUT,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTH.EMAIL_ALREADY_TAKEN',
    });
    expect(await countCollection(app.persistence, COLLECTIONS.TENANTS)).toBe(1);
  });

  it('rejects an email that belongs to platform staff', async () => {
    const { app, service } = buildApp();
    await app.persistence
      .collection(COLLECTIONS.PLATFORM_USERS)
      .insert(makeCanonicalPlatformUser());
    const token = onboardingTokenFor(app, {
      email: 'admin@orca-platform.vn',
    });

    await expect(
      service.registerGoogleBusiness({
        onboardingToken: token,
        ...CANONICAL_INPUT,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTH.EMAIL_ALREADY_TAKEN',
    });
  });

  it('rejects a googleSub already linked to another seller user', async () => {
    const { app, service } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    await app.persistence
      .collection(COLLECTIONS.USERS)
      .update(scenario.ownerUser.id, (current) => ({
        ...current,
        googleSub: CANONICAL_GOOGLE_IDS.GOOGLE_SUB_OWNER,
      }));
    const token = onboardingTokenFor(app, {
      email: 'brand.new@gmail.com',
      googleSub: CANONICAL_GOOGLE_IDS.GOOGLE_SUB_OWNER,
    });

    await expect(
      service.registerGoogleBusiness({
        onboardingToken: token,
        ...CANONICAL_INPUT,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTH.EMAIL_ALREADY_TAKEN',
    });
  });

  it('rejects a company name whose slug already exists', async () => {
    const { app, controller } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    const token = onboardingTokenFor(app);

    await expect(
      controller.register(
        {
          onboardingToken: token,
          ...CANONICAL_INPUT,
          companyName: scenario.tenant.name,
        },
        captureResponse().response,
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTH.COMPANY_NAME_ALREADY_TAKEN',
    });
    expect(await countCollection(app.persistence, COLLECTIONS.TENANTS)).toBe(1);
  });

  it('rejects a tax id already registered to an active tenant', async () => {
    const { app, service } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    const setting: TenantSettingDoc = {
      id: '00000900-0000-4000-8000-000000000101',
      tenantId: scenario.tenant.id,
      key: 'COMPANY_TAX_ID',
      value: '0312345678',
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      deletedAt: null,
    };
    await app.persistence
      .collection(COLLECTIONS.TENANT_SETTINGS)
      .insert(setting);
    const token = onboardingTokenFor(app);

    await expect(
      service.registerGoogleBusiness({
        onboardingToken: token,
        ...CANONICAL_INPUT,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTH.TAX_ID_ALREADY_TAKEN',
    });
    expect(await countCollection(app.persistence, COLLECTIONS.TENANTS)).toBe(1);
  });

  it('keeps the session-only refresh cookie without rememberSession', async () => {
    const { app, controller } = buildApp();
    const token = onboardingTokenFor(app);
    const { response, cookies } = captureResponse();

    await controller.register(
      { onboardingToken: token, ...CANONICAL_INPUT },
      response,
    );
    expect(cookies[0]?.options.expires).toBeUndefined();
  });

  it('rejects cross-origin browser requests when AUTH_WEB_ORIGIN is configured', async () => {
    const { app, controller } = buildApp();
    const token = onboardingTokenFor(app);
    const previous = process.env['AUTH_WEB_ORIGIN'];
    process.env['AUTH_WEB_ORIGIN'] = 'https://app.orca.vn';
    try {
      await expect(
        controller.register(
          { onboardingToken: token, ...CANONICAL_INPUT },
          captureResponse().response,
          { headers: { origin: 'https://evil.example' } },
        ),
      ).rejects.toMatchObject({
        statusCode: 403,
        code: 'AUTH.INVALID_ORIGIN',
      });

      await expect(
        controller.register(
          { onboardingToken: token, ...CANONICAL_INPUT },
          captureResponse().response,
          { headers: { origin: 'https://app.orca.vn' } },
        ),
      ).resolves.toMatchObject({ status: 'AUTHENTICATED' });
    } finally {
      if (previous === undefined) delete process.env['AUTH_WEB_ORIGIN'];
      else process.env['AUTH_WEB_ORIGIN'] = previous;
    }
  });

  it('ignores a Google avatar that is not a clean https URL', async () => {
    const { app, controller } = buildApp();
    const token = onboardingTokenFor(app, {
      avatarUrl: 'http://insecure.example/avatar.png',
    });

    const body = await controller.register(
      { onboardingToken: token, ...CANONICAL_INPUT },
      captureResponse().response,
    );
    expect(body.user.avatarUrl).toBeNull();
    expect(body.user.googleSubLinked).toBe(true);
    expect(body.user.version).toBe(1);
    expect(
      await app.persistence
        .collection(COLLECTIONS.USERS)
        .findOne((doc) => doc.email === NEW_EMAIL),
    ).toMatchObject({ avatarUrl: null });
  });

  it('rejects non-string JSON fields with 400 instead of throwing TypeError', async () => {
    const { app, service } = buildApp();
    const token = onboardingTokenFor(app);

    await expect(
      service.registerGoogleBusiness({
        onboardingToken: token,
        fullName: 123 as unknown as string,
        phone: CANONICAL_INPUT.phone,
        companyName: CANONICAL_INPUT.companyName,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'AUTH.INVALID_GOOGLE_PAYLOAD',
    });
  });
});
