import { describe, expect, it } from '@jest/globals';

import {
  CANONICAL_GOOGLE_IDS,
  COLLECTIONS,
  createTestApp,
  makeCanonicalTenant,
  makeCanonicalUser,
  makeCanonicalVerifiedGoogleIdentity,
  seedCanonicalGoogleAuthScenario,
  type OutboxEventDoc,
} from '../../src/lib/google-oauth/shared';
import {
  C04_CONTROLLERS,
  C04_PROVIDERS,
  GoogleSessionLoginController,
  GoogleSessionLoginService,
  type GoogleAuthResponsePort,
  type GoogleRefreshCookieOptions,
} from '../../src/lib/google-oauth/features/google-session-login';

const NOW_ISO = '2026-11-15T14:00:00.000Z';
const OWNER_TOKEN = 'google-id-token-owner';
const STAFF_TOKEN = 'google-id-token-pending-staff';
const NEW_USER_TOKEN = 'google-id-token-new-user';

function buildApp() {
  const app = createTestApp({
    controllers: C04_CONTROLLERS,
    providers: C04_PROVIDERS,
    nowIso: NOW_ISO,
  });
  return {
    app,
    controller: app.get(GoogleSessionLoginController),
    service: app.get(GoogleSessionLoginService),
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

async function outboxTypes(app: ReturnType<typeof buildApp>['app']) {
  const events = await app.persistence
    .collection(COLLECTIONS.OUTBOX_EVENTS)
    .findMany(() => true);
  return events.map((event: OutboxEventDoc) => event.type);
}

describe('C04 Google session login', () => {
  it('authenticates an ACTIVE user already linked to Google', async () => {
    const { app, controller } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    await app.persistence
      .collection(COLLECTIONS.USERS)
      .update(scenario.ownerUser.id, (current) => ({
        ...current,
        googleSub: CANONICAL_GOOGLE_IDS.GOOGLE_SUB_OWNER,
      }));
    app.googleVerifier.registerValidToken(
      OWNER_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );
    const { response, cookies, headers } = captureResponse();

    const body = await controller.login(
      { idToken: OWNER_TOKEN, rememberSession: true },
      response,
    );

    expect(body.status).toBe('AUTHENTICATED');
    if (body.status !== 'AUTHENTICATED') throw new Error('unreachable');
    expect(body.accessToken.length).toBeGreaterThan(10);
    expect(body.expiresIn).toBe(900);
    expect(body.user).toMatchObject({
      userId: scenario.ownerUser.id,
      tenantId: scenario.tenant.id,
      actorScope: 'TENANT',
      email: 'owner@orcafashion.vn',
      roles: ['SELLER_OWNER'],
      serviceStatus: 'ACTIVE',
      warehouseIds: [],
    });
    expect(body).not.toHaveProperty('refreshToken');
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatchObject({
      name: 'orca_refresh',
      options: {
        httpOnly: true,
        sameSite: 'strict',
        path: '/api/v1/auth',
      },
    });
    expect(cookies[0]?.options.expires).toBeInstanceOf(Date);
    expect(headers['Cache-Control']).toBe('no-store');
    expect(await outboxTypes(app)).toEqual([]);

    const sessions = await app.persistence
      .collection(COLLECTIONS.REFRESH_TOKENS)
      .findMany(() => true);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      userId: scenario.ownerUser.id,
      rememberSession: true,
    });
    expect(sessions[0]?.tokenHash).not.toBe(cookies[0]?.value);
  });

  it('auto-links googleSub on the first ACTIVE Google login', async () => {
    const { app, controller } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    app.googleVerifier.registerValidToken(
      OWNER_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );
    const { response } = captureResponse();

    const body = await controller.login({ idToken: OWNER_TOKEN }, response);
    expect(body.status).toBe('AUTHENTICATED');

    const owner = await app.persistence
      .collection(COLLECTIONS.USERS)
      .findById(scenario.ownerUser.id);
    expect(owner).toMatchObject({
      googleSub: CANONICAL_GOOGLE_IDS.GOOGLE_SUB_OWNER,
      lastLoginAt: NOW_ISO,
      avatarUrl: 'https://lh3.googleusercontent.com/a/orca-owner-avatar',
      status: 'ACTIVE',
      version: 2,
    });
    expect(await outboxTypes(app)).toEqual(['user.google_linked']);
  });

  it('activates an invited PENDING staff member and closes INVITATION tokens', async () => {
    const { app, controller } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    app.googleVerifier.registerValidToken(
      STAFF_TOKEN,
      makeCanonicalVerifiedGoogleIdentity({
        googleSub: CANONICAL_GOOGLE_IDS.GOOGLE_SUB_STAFF,
        email: 'staff.invited@orcafashion.vn',
        fullName: 'Trần Thị Nhân Viên',
      }),
    );
    const { response } = captureResponse();

    const body = await controller.login({ idToken: STAFF_TOKEN }, response);
    expect(body.status).toBe('AUTHENTICATED');
    if (body.status !== 'AUTHENTICATED') throw new Error('unreachable');
    expect(body.user).toMatchObject({
      userId: scenario.pendingStaffUser.id,
      email: 'staff.invited@orcafashion.vn',
      roles: ['SELLER_STAFF'],
    });

    const staff = await app.persistence
      .collection(COLLECTIONS.USERS)
      .findById(scenario.pendingStaffUser.id);
    expect(staff).toMatchObject({
      status: 'ACTIVE',
      googleSub: CANONICAL_GOOGLE_IDS.GOOGLE_SUB_STAFF,
      emailVerifiedAt: NOW_ISO,
      lastLoginAt: NOW_ISO,
      version: 2,
    });

    const invitation = await app.persistence
      .collection(COLLECTIONS.USER_TOKENS)
      .findById(scenario.invitationToken.id);
    expect(invitation?.usedAt).toBe(NOW_ISO);
    expect(await outboxTypes(app)).toEqual([
      'user.invitation_accepted_via_google',
    ]);
  });

  it('rejects LOCKED users and suspended or blacklisted tenants with 403', async () => {
    const { app, controller } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    app.googleVerifier.registerValidToken(
      OWNER_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );

    await app.persistence
      .collection(COLLECTIONS.USERS)
      .update(scenario.ownerUser.id, (current) => ({
        ...current,
        status: 'LOCKED',
      }));
    await expect(
      controller.login({ idToken: OWNER_TOKEN }, captureResponse().response),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'AUTH.ACCOUNT_SUSPENDED',
    });

    await app.persistence
      .collection(COLLECTIONS.USERS)
      .update(scenario.ownerUser.id, (current) => ({
        ...current,
        status: 'ACTIVE',
      }));
    await app.persistence
      .collection(COLLECTIONS.TENANTS)
      .update(scenario.tenant.id, (current) => ({
        ...current,
        status: 'SUSPENDED',
      }));
    await expect(
      controller.login({ idToken: OWNER_TOKEN }, captureResponse().response),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'AUTH.ACCOUNT_SUSPENDED',
    });

    await app.persistence
      .collection(COLLECTIONS.TENANTS)
      .update(scenario.tenant.id, (current) => ({
        ...current,
        status: 'ACTIVE',
      }));
    app.suspensionCheck.blacklistTenant(scenario.tenant.id);
    await expect(
      controller.login({ idToken: OWNER_TOKEN }, captureResponse().response),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'AUTH.ACCOUNT_SUSPENDED',
    });
  });

  it('returns ONBOARDING_REQUIRED with a 900s token for a brand-new Google user', async () => {
    const { app, controller } = buildApp();
    await seedCanonicalGoogleAuthScenario(app.persistence);
    app.googleVerifier.registerValidToken(
      NEW_USER_TOKEN,
      makeCanonicalVerifiedGoogleIdentity({
        googleSub: CANONICAL_GOOGLE_IDS.GOOGLE_SUB_NEW_USER,
        email: 'new.seller@gmail.com',
        fullName: 'Lê Thị Chủ Shop Mới',
      }),
    );

    const body = await controller.login(
      { idToken: NEW_USER_TOKEN },
      captureResponse().response,
    );
    expect(body).toMatchObject({
      status: 'ONBOARDING_REQUIRED',
      expiresIn: 900,
      googleProfile: {
        email: 'new.seller@gmail.com',
        fullName: 'Lê Thị Chủ Shop Mới',
        avatarUrl: 'https://lh3.googleusercontent.com/a/orca-owner-avatar',
      },
    });
    if (body.status !== 'ONBOARDING_REQUIRED') throw new Error('unreachable');
    const claims = app.onboardingTokens.verify(body.onboardingToken);
    expect(claims.googleSub).toBe(CANONICAL_GOOGLE_IDS.GOOGLE_SUB_NEW_USER);
    expect(claims.expiresAt - claims.issuedAt).toBe(900);
  });

  it('blocks platform staff accounts', async () => {
    const { app, controller } = buildApp();
    await seedCanonicalGoogleAuthScenario(app.persistence);
    app.googleVerifier.registerValidToken(
      'google-id-token-platform',
      makeCanonicalVerifiedGoogleIdentity({
        email: 'admin@orca-platform.vn',
      }),
    );

    await expect(
      controller.login(
        { idToken: 'google-id-token-platform' },
        captureResponse().response,
      ),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'AUTH.GOOGLE_PLATFORM_ACCOUNT_FORBIDDEN',
    });
  });

  it('rejects a googleSub already bound to a different subject', async () => {
    const { app, controller } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    await app.persistence
      .collection(COLLECTIONS.USERS)
      .update(scenario.ownerUser.id, (current) => ({
        ...current,
        googleSub: 'google-oauth2|another-subject',
      }));
    app.googleVerifier.registerValidToken(
      OWNER_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );

    await expect(
      controller.login({ idToken: OWNER_TOKEN }, captureResponse().response),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTH.GOOGLE_IDENTITY_CONFLICT',
    });
  });

  it('requires workspaceSlug when one email belongs to several workspaces', async () => {
    const { app, controller } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    const secondTenant = makeCanonicalTenant({
      id: CANONICAL_GOOGLE_IDS.SECOND_TENANT_ID,
      name: 'Second Workspace',
      slug: 'second-workspace',
    });
    await app.persistence.collection(COLLECTIONS.TENANTS).insert(secondTenant);
    await app.persistence.collection(COLLECTIONS.USERS).insert(
      makeCanonicalUser({
        id: '00000200-0000-4000-8000-000000000777',
        tenantId: secondTenant.id,
        email: 'owner@orcafashion.vn',
      }),
    );
    app.googleVerifier.registerValidToken(
      OWNER_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );

    await expect(
      controller.login({ idToken: OWNER_TOKEN }, captureResponse().response),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTH.WORKSPACE_REQUIRED',
    });

    const body = await controller.login(
      { idToken: OWNER_TOKEN, workspaceSlug: 'second-workspace' },
      captureResponse().response,
    );
    expect(body.status).toBe('AUTHENTICATED');
    if (body.status !== 'AUTHENTICATED') throw new Error('unreachable');
    expect(body.user.tenantId).toBe(secondTenant.id);

    await expect(
      controller.login(
        { idToken: OWNER_TOKEN, workspaceSlug: 'missing-workspace' },
        captureResponse().response,
      ),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTH.WORKSPACE_REQUIRED',
    });
    expect(scenario.ownerUser.tenantId).toBe(scenario.tenant.id);
  });

  it('keeps the refresh cookie session-only when rememberSession is false', async () => {
    const { app, controller } = buildApp();
    await seedCanonicalGoogleAuthScenario(app.persistence);
    app.googleVerifier.registerValidToken(
      OWNER_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );
    const { response, cookies } = captureResponse();

    await controller.login({ idToken: OWNER_TOKEN }, response);
    expect(cookies[0]?.options.expires).toBeUndefined();
  });

  it('rejects cross-origin browser requests when AUTH_WEB_ORIGIN is configured', async () => {
    const { app, controller } = buildApp();
    await seedCanonicalGoogleAuthScenario(app.persistence);
    app.googleVerifier.registerValidToken(
      OWNER_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );
    const previous = process.env['AUTH_WEB_ORIGIN'];
    process.env['AUTH_WEB_ORIGIN'] = 'https://app.orca.vn';
    try {
      await expect(
        controller.login({ idToken: OWNER_TOKEN }, captureResponse().response, {
          headers: { origin: 'https://evil.example' },
        }),
      ).rejects.toMatchObject({
        statusCode: 403,
        code: 'AUTH.INVALID_ORIGIN',
      });

      await expect(
        controller.login({ idToken: OWNER_TOKEN }, captureResponse().response, {
          headers: { referer: 'https://app.orca.vn/login' },
        }),
      ).resolves.toMatchObject({ status: 'AUTHENTICATED' });

      // Direct controller calls without browser headers stay allowed (unit harness).
      await expect(
        controller.login({ idToken: OWNER_TOKEN }, captureResponse().response),
      ).resolves.toMatchObject({ status: 'AUTHENTICATED' });
    } finally {
      if (previous === undefined) delete process.env['AUTH_WEB_ORIGIN'];
      else process.env['AUTH_WEB_ORIGIN'] = previous;
    }
  });

  it('rejects empty or invalid tokens before touching persistence', async () => {
    const { service } = buildApp();
    await expect(
      service.loginWithGoogle({ idToken: '' }),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'AUTH.GOOGLE_TOKEN_INVALID',
    });
    await expect(
      service.loginWithGoogle({ idToken: 'not-a-google-token' }),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'AUTH.GOOGLE_TOKEN_INVALID',
    });
    await expect(
      service.loginWithGoogle({
        idToken: 123 as unknown as string,
      }),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'AUTH.GOOGLE_TOKEN_INVALID',
    });
    await expect(
      service.loginWithGoogle({
        idToken: OWNER_TOKEN,
        workspaceSlug: 999 as unknown as string,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'AUTH.INVALID_GOOGLE_PAYLOAD',
    });
  });
});
