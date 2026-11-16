import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Controller, Get, Param } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from '@jest/globals';

import { AuthClock } from '../../src/lib/adapters/auth-clock';
import { AuthTokens as AuthTokensImpl } from '../../src/lib/adapters/auth-tokens';
import {
  C03_CONTROLLERS,
  GoogleTokenAuthService,
} from '../../src/lib/google-oauth/features/google-token-auth';
import {
  C04_CONTROLLERS,
  GOOGLE_REFRESH_COOKIE_NAME,
  GoogleSessionLoginController,
  type GoogleAuthResponsePort,
  type GoogleRefreshCookieOptions,
  GoogleSessionLoginService,
} from '../../src/lib/google-oauth/features/google-session-login';
import {
  C05_CONTROLLERS,
  GoogleBusinessOnboardingController,
  GoogleBusinessOnboardingService,
} from '../../src/lib/google-oauth/features/google-business-onboarding';
import {
  C06_CONTROLLERS,
  GoogleAccountLinkingService,
} from '../../src/lib/google-oauth/features/google-account-linking';
import {
  CANONICAL_GOOGLE_IDS,
  COLLECTIONS,
  FakeGoogleIdentityVerifier,
  FakeTenantSuspensionCheck,
  InMemoryGoogleOAuthPersistence,
  makeCanonicalVerifiedGoogleIdentity,
  seedCanonicalGoogleAuthScenario,
  type GoogleLoginOutcome,
  type RegisterGoogleBusinessOutcome,
} from '../../src/lib/google-oauth/shared';
import {
  JwtGoogleOnboardingTokenAdapter,
  JwtGoogleSessionMinter,
  SystemGoogleOAuthClock,
} from '../../src/lib/google-oauth/runtime';

const ONBOARDING_SECRET = 'e2e-google-onboarding-secret-0123456789';

/**
 * Cross-package E2E regression for orca-user-google-oauth.
 *
 * Uses the in-memory canonical persistence but the *real* JWT onboarding token
 * adapter and the *real* `AuthTokens`-backed session minter, so the cookie and
 * access token produced here are the same artifacts the Nest runtime issues.
 */
function buildStack() {
  const persistence = new InMemoryGoogleOAuthPersistence();
  const clock = new SystemGoogleOAuthClock();
  const verifier = new FakeGoogleIdentityVerifier();
  const onboardingTokens = new JwtGoogleOnboardingTokenAdapter({
    secret: ONBOARDING_SECRET,
  });
  const suspensionCheck = new FakeTenantSuspensionCheck();
  const config = {
    getOrThrow: (key: string) =>
      key === 'JWT_ACCESS_SECRET'
        ? 'e2e-access-secret-0123456789abcdef'
        : 'e2e-refresh-secret-0123456789abcdef',
  } as unknown as ConfigService;
  const authTokens = new AuthTokensImpl(config, new AuthClock());
  const sessionMinter = new JwtGoogleSessionMinter(authTokens);

  const loginService = new GoogleSessionLoginService(
    persistence,
    clock,
    verifier,
    onboardingTokens,
    suspensionCheck,
    sessionMinter,
  );
  const onboardingService = new GoogleBusinessOnboardingService(
    persistence,
    clock,
    verifier,
    onboardingTokens,
    suspensionCheck,
    sessionMinter,
  );

  return {
    persistence,
    verifier,
    onboardingTokens,
    suspensionCheck,
    authTokens,
    login: new GoogleSessionLoginController(loginService),
    register: new GoogleBusinessOnboardingController(onboardingService),
  };
}

interface CapturedResponse {
  readonly response: GoogleAuthResponsePort;
  readonly cookies: Array<{
    name: string;
    value: string;
    options: GoogleRefreshCookieOptions;
  }>;
}

function captureResponse(): CapturedResponse {
  const cookies: CapturedResponse['cookies'] = [];
  return {
    cookies,
    response: {
      cookie(name, value, options) {
        cookies.push({ name, value, options });
      },
      setHeader() {
        // no-op in the in-process harness
      },
    },
  };
}

const NEW_USER_EMAIL = 'e2e.new.seller@gmail.com';
const NEW_USER_SUB = 'google-oauth2|e2e-new-user';

async function loginNewUser(stack: ReturnType<typeof buildStack>) {
  stack.verifier.registerValidToken(
    'e2e-new-user-token',
    makeCanonicalVerifiedGoogleIdentity({
      googleSub: NEW_USER_SUB,
      email: NEW_USER_EMAIL,
      fullName: 'Lê Thị Chủ Shop Mới',
    }),
  );
  const { response } = captureResponse();
  return stack.login.login({ idToken: 'e2e-new-user-token' }, response);
}

describe('Google OAuth E2E — scenario 1: ACTIVE user auto-links and enters dashboard', () => {
  it('issues a verifiable access token and the orca_refresh cookie', async () => {
    const stack = buildStack();
    const scenario = await seedCanonicalGoogleAuthScenario(stack.persistence);
    stack.verifier.registerValidToken(
      'e2e-owner-token',
      makeCanonicalVerifiedGoogleIdentity(),
    );
    const captured = captureResponse();

    const body = await stack.login.login(
      { idToken: 'e2e-owner-token', rememberSession: true },
      captured.response,
    );

    expect(body.status).toBe('AUTHENTICATED');
    if (body.status !== 'AUTHENTICATED') throw new Error('unreachable');
    expect(body.user).toMatchObject({
      userId: scenario.ownerUser.id,
      tenantId: scenario.tenant.id,
      actorScope: 'TENANT',
      email: 'owner@orcafashion.vn',
      roles: ['SELLER_OWNER'],
    });
    expect(body).not.toHaveProperty('refreshToken');

    const claims = stack.authTokens.verify(body.accessToken, 'access');
    expect(claims).toMatchObject({
      userId: scenario.ownerUser.id,
      tenantId: scenario.tenant.id,
    });

    const cookie = captured.cookies[0];
    expect(cookie?.name).toBe(GOOGLE_REFRESH_COOKIE_NAME);
    if (!cookie) throw new Error('missing refresh cookie');
    expect(cookie.options).toMatchObject({
      httpOnly: true,
      sameSite: 'strict',
      path: '/api/v1/auth',
    });
    expect(stack.authTokens.verify(cookie.value, 'refresh')).toMatchObject({
      userId: scenario.ownerUser.id,
      tenantId: scenario.tenant.id,
    });

    const stored = await stack.persistence
      .collection(COLLECTIONS.REFRESH_TOKENS)
      .findOne((doc) => doc.userId === scenario.ownerUser.id);
    expect(stored?.tokenHash).toBe(stack.authTokens.hash(cookie.value));

    const owner = await stack.persistence
      .collection(COLLECTIONS.USERS)
      .findById(scenario.ownerUser.id);
    expect(owner).toMatchObject({
      googleSub: CANONICAL_GOOGLE_IDS.GOOGLE_SUB_OWNER,
      status: 'ACTIVE',
      version: 2,
    });

    const events = await stack.persistence
      .collection(COLLECTIONS.OUTBOX_EVENTS)
      .findMany(() => true);
    expect(events.map((event) => event.type)).toEqual(['user.google_linked']);
  });
});

describe('Google OAuth E2E — scenario 2: PENDING invitee activates and enters workspace', () => {
  it('flips PENDING to ACTIVE, closes INVITATION and issues a session', async () => {
    const stack = buildStack();
    const scenario = await seedCanonicalGoogleAuthScenario(stack.persistence);
    stack.verifier.registerValidToken(
      'e2e-staff-token',
      makeCanonicalVerifiedGoogleIdentity({
        googleSub: CANONICAL_GOOGLE_IDS.GOOGLE_SUB_STAFF,
        email: 'staff.invited@orcafashion.vn',
        fullName: 'Trần Thị Nhân Viên',
      }),
    );
    const captured = captureResponse();

    const body = await stack.login.login(
      { idToken: 'e2e-staff-token' },
      captured.response,
    );
    expect(body.status).toBe('AUTHENTICATED');
    if (body.status !== 'AUTHENTICATED') throw new Error('unreachable');
    expect(body.user.roles).toEqual(['SELLER_STAFF']);

    const staff = await stack.persistence
      .collection(COLLECTIONS.USERS)
      .findById(scenario.pendingStaffUser.id);
    expect(staff).toMatchObject({
      status: 'ACTIVE',
      googleSub: CANONICAL_GOOGLE_IDS.GOOGLE_SUB_STAFF,
      version: 2,
    });
    expect(staff?.emailVerifiedAt).not.toBeNull();
    expect(staff?.lastLoginAt).not.toBeNull();

    const invitation = await stack.persistence
      .collection(COLLECTIONS.USER_TOKENS)
      .findById(scenario.invitationToken.id);
    expect(invitation?.usedAt).toBe(staff?.emailVerifiedAt);

    const events = await stack.persistence
      .collection(COLLECTIONS.OUTBOX_EVENTS)
      .findMany(() => true);
    expect(events.map((event) => event.type)).toEqual([
      'user.invitation_accepted_via_google',
    ]);

    const cookie = captured.cookies[0];
    if (!cookie) throw new Error('missing refresh cookie');
    expect(stack.authTokens.verify(cookie.value, 'refresh').userId).toBe(
      scenario.pendingStaffUser.id,
    );
  });
});

describe('Google OAuth E2E — scenario 3: new user onboards without OTP or password', () => {
  it('returns ONBOARDING_REQUIRED, then creates tenant + owner and auto-logs in', async () => {
    const stack = buildStack();
    await seedCanonicalGoogleAuthScenario(stack.persistence);

    const loginBody = await loginNewUser(stack);
    expect(loginBody).toMatchObject({
      status: 'ONBOARDING_REQUIRED',
      expiresIn: 900,
      googleProfile: {
        email: NEW_USER_EMAIL,
        fullName: 'Lê Thị Chủ Shop Mới',
      },
    });
    if (loginBody.status !== 'ONBOARDING_REQUIRED')
      throw new Error('unreachable');

    const claims = stack.onboardingTokens.verify(loginBody.onboardingToken);
    expect(claims.expiresAt - claims.issuedAt).toBe(900);
    expect(claims.googleSub).toBe(NEW_USER_SUB);

    const captured = captureResponse();
    const registerBody = await stack.register.register(
      {
        onboardingToken: loginBody.onboardingToken,
        fullName: 'Lê Thị Chủ Shop Mới',
        phone: '0901234567',
        companyName: 'Công Ty TNHH E2E Google',
        taxId: '0312345678',
      },
      captured.response,
    );

    expect(registerBody).toMatchObject({
      status: 'AUTHENTICATED',
      tenantSlug: 'cong-ty-tnhh-e2e-google',
      expiresIn: 900,
    });
    expect(registerBody.user).toMatchObject({
      tenantId: registerBody.tenantId,
      email: NEW_USER_EMAIL,
      roles: ['SELLER_OWNER'],
      serviceStatus: 'PENDING_ACTIVATION',
    });

    const tenant = await stack.persistence
      .collection(COLLECTIONS.TENANTS)
      .findById(registerBody.tenantId);
    expect(tenant).toMatchObject({
      status: 'ACTIVE',
      serviceStatus: 'PENDING_ACTIVATION',
      deletedAt: null,
    });

    const user = await stack.persistence
      .collection(COLLECTIONS.USERS)
      .findOne(
        (doc) =>
          doc.email === NEW_USER_EMAIL &&
          doc.tenantId === registerBody.tenantId,
      );
    expect(user).toMatchObject({
      googleSub: NEW_USER_SUB,
      passwordHash: '',
      status: 'ACTIVE',
    });
    expect(user?.emailVerifiedAt).not.toBeNull();

    const userRoles = await stack.persistence
      .collection(COLLECTIONS.USER_ROLES)
      .findMany((doc) => doc.userId === user?.id);
    const roles = await stack.persistence
      .collection(COLLECTIONS.ROLES)
      .findMany((doc) => userRoles.some((link) => link.roleId === doc.id));
    expect(roles.map((role) => role.code)).toEqual(['SELLER_OWNER']);

    const settings = await stack.persistence
      .collection(COLLECTIONS.TENANT_SETTINGS)
      .findMany((doc) => doc.tenantId === registerBody.tenantId);
    expect(settings.map((doc) => doc.key).sort()).toEqual([
      'COMPANY_PHONE',
      'COMPANY_TAX_ID',
    ]);

    const cookie = captured.cookies[0];
    if (!cookie) throw new Error('missing refresh cookie');
    const refreshClaims = stack.authTokens.verify(cookie.value, 'refresh');
    expect(refreshClaims).toMatchObject({
      userId: user?.id,
      tenantId: registerBody.tenantId,
    });
    const accessClaims = stack.authTokens.verify(
      registerBody.accessToken,
      'access',
    );
    expect(accessClaims.tenantId).toBe(registerBody.tenantId);

    const events = await stack.persistence
      .collection(COLLECTIONS.OUTBOX_EVENTS)
      .findMany(() => true);
    expect(events.map((event) => event.type)).toEqual([
      'user.google_business_registered',
    ]);
  });

  it('keeps the onboarding token single-purpose and rejects tampering', async () => {
    const stack = buildStack();
    const loginBody = await loginNewUser(stack);
    if (loginBody.status !== 'ONBOARDING_REQUIRED')
      throw new Error('unreachable');

    expect(() =>
      stack.onboardingTokens.verify(`${loginBody.onboardingToken}x`),
    ).toThrow('Google onboarding session has expired or is invalid.');
  });
});

describe('Google OAuth E2E — HTTP route precedence and cookie transport', () => {
  @Controller('v1/auth')
  class DynamicAuthController {
    @Get('google/config')
    shadowConfig() {
      return { route: 'dynamic-shadow-config' };
    }

    @Get('tax-id/:taxId')
    lookupTaxId(@Param('taxId') taxId: string) {
      return { route: 'tax-id-lookup', taxId };
    }

    @Get(':taxId')
    dynamic(@Param('taxId') taxId: string) {
      return { route: 'dynamic-tax-id', taxId };
    }
  }

  it('serves the static /google/* routes and sets the HttpOnly cookie', async () => {
    const loginOutcome: GoogleLoginOutcome = {
      status: 'AUTHENTICATED',
      accessToken: 'access-token-e2e',
      refreshToken: 'refresh-token-e2e',
      refreshExpiresAt: new Date('2026-11-22T14:00:00.000Z'),
      rememberSession: true,
      expiresIn: 900,
      user: {
        userId: CANONICAL_GOOGLE_IDS.OWNER_USER_ID,
        tenantId: CANONICAL_GOOGLE_IDS.TENANT_ID,
        actorScope: 'TENANT',
        email: 'owner@orcafashion.vn',
        fullName: 'Nguyễn Văn Chủ Shop',
        phone: null,
        avatarUrl: null,
        roles: ['SELLER_OWNER'],
        permissions: [],
        warehouseIds: [],
        serviceStatus: 'ACTIVE',
      },
    };
    const registerOutcome: RegisterGoogleBusinessOutcome = {
      status: 'AUTHENTICATED',
      tenantId: '00000100-0000-4000-8000-000000000109',
      tenantSlug: 'e2e-google',
      accessToken: 'access-token-new',
      refreshToken: 'refresh-token-new',
      refreshExpiresAt: new Date('2026-11-22T14:00:00.000Z'),
      rememberSession: false,
      expiresIn: 900,
      user: loginOutcome.user,
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [
        ...C03_CONTROLLERS,
        ...C04_CONTROLLERS,
        ...C05_CONTROLLERS,
        ...C06_CONTROLLERS,
        DynamicAuthController,
      ],
      providers: [
        {
          provide: GoogleTokenAuthService,
          useValue: {
            getPublicConfig: () => ({ enabled: true, clientId: 'client-e2e' }),
          },
        },
        {
          provide: GoogleSessionLoginService,
          useValue: { loginWithGoogle: async () => loginOutcome },
        },
        {
          provide: GoogleBusinessOnboardingService,
          useValue: { registerGoogleBusiness: async () => registerOutcome },
        },
        {
          provide: GoogleAccountLinkingService,
          useValue: {
            linkAccount: async () => ({
              userId: CANONICAL_GOOGLE_IDS.OWNER_USER_ID,
              tenantId: CANONICAL_GOOGLE_IDS.TENANT_ID,
              email: 'owner@orcafashion.vn',
              googleSubLinked: true,
              linkedAt: '2026-11-15T14:00:00.000Z',
              version: 2,
            }),
          },
        },
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    app.useLogger(false);
    await app.listen(0);
    const baseUrl = await app.getUrl();

    try {
      const configResponse = await fetch(`${baseUrl}/v1/auth/google/config`);
      expect(configResponse.status).toBe(200);
      expect(await configResponse.json()).toEqual({
        enabled: true,
        clientId: 'client-e2e',
      });

      const loginResponse = await fetch(`${baseUrl}/v1/auth/google/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ idToken: 'token' }),
      });
      expect(loginResponse.status).toBe(200);
      const setCookie = loginResponse.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain(
        `${GOOGLE_REFRESH_COOKIE_NAME}=refresh-token-e2e`,
      );
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('Path=/api/v1/auth');
      const loginBody = (await loginResponse.json()) as Record<string, unknown>;
      expect(loginBody).toMatchObject({
        status: 'AUTHENTICATED',
        accessToken: 'access-token-e2e',
      });
      expect(loginBody).not.toHaveProperty('refreshToken');

      const registerResponse = await fetch(
        `${baseUrl}/v1/auth/google/register`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ onboardingToken: 'token' }),
        },
      );
      expect(registerResponse.status).toBe(200);
      expect(
        (await registerResponse.json()) as Record<string, unknown>,
      ).toMatchObject({ status: 'AUTHENTICATED', tenantSlug: 'e2e-google' });

      const taxLookup = await fetch(`${baseUrl}/v1/auth/tax-id/0312345678`);
      expect(await taxLookup.json()).toEqual({
        route: 'tax-id-lookup',
        taxId: '0312345678',
      });

      const dynamic = await fetch(`${baseUrl}/v1/auth/unknown-workspace`);
      expect(await dynamic.json()).toEqual({
        route: 'dynamic-tax-id',
        taxId: 'unknown-workspace',
      });
    } finally {
      await app.close();
    }
  });
});

describe('Google OAuth E2E — cross-package data-flow audit', () => {
  const backendRoot = path.resolve(__dirname, '../../../..');
  const frontendRoot = path.resolve(backendRoot, '../smartchain_fe');
  const hasFrontendRepo = existsSync(
    path.join(frontendRoot, 'src/features/google-oauth/shared/contracts.ts'),
  );
  const itIfFrontend = hasFrontendRepo ? it : it.skip;

  function readBackendFile(relative: string): string {
    return readFileSync(path.join(backendRoot, relative), 'utf8');
  }

  function readFrontendFile(relative: string): string {
    return readFileSync(path.join(frontendRoot, relative), 'utf8');
  }

  itIfFrontend(
    'keeps FE and BE contracts aligned on status, onboardingToken and googleProfile',
    () => {
      const feContracts = readFrontendFile(
        'src/features/google-oauth/shared/contracts.ts',
      );
      expect(feContracts).toContain("status: 'AUTHENTICATED'");
      expect(feContracts).toContain("status: 'ONBOARDING_REQUIRED'");
      expect(feContracts).toContain('onboardingToken');
      expect(feContracts).toContain('googleProfile');
      expect(feContracts).toContain('tenantSlug');
      expect(feContracts).toContain('accessToken');
      expect(feContracts).not.toContain('refreshToken');
    },
  );

  it('keeps passwordHash empty for Google-created users', () => {
    const onboarding = readBackendFile(
      'packages/iam/src/lib/google-oauth/features/google-business-onboarding/google-business-onboarding.service.ts',
    );
    expect(onboarding).toContain('passwordHash');
    expect(onboarding).toMatch(/passwordHash:\s*''/);
  });

  it('wires the Google controllers before dynamic auth routes in IamModule', () => {
    const moduleSource = readBackendFile('packages/iam/src/lib/iam.module.ts');
    expect(moduleSource).toContain('...C03_CONTROLLERS');
    expect(moduleSource).toContain('...C06_CONTROLLERS');
    expect(moduleSource.indexOf('...C03_CONTROLLERS')).toBeLessThan(
      moduleSource.indexOf('...C06_CONTROLLERS'),
    );
    const appModuleSource = readBackendFile('apps/api/src/app/app.module.ts');
    expect(appModuleSource).toContain('IamModule');
  });

  itIfFrontend(
    'integrates the FE login and onboarding flows with the authenticated forms',
    () => {
      const loginForm = readFrontendFile(
        'src/features/auth/components/LoginForm.tsx',
      );
      expect(loginForm).toContain('GoogleLoginFlow');
      const registerForm = readFrontendFile(
        'src/features/auth/components/RegisterBusinessForm.tsx',
      );
      expect(registerForm).toContain('GoogleOnboardingStep');
      expect(registerForm).toContain('googleOnboarding');
      const vi = JSON.parse(readFrontendFile('messages/vi.json')) as Record<
        string,
        Record<string, unknown>
      >;
      const en = JSON.parse(readFrontendFile('messages/en.json')) as Record<
        string,
        Record<string, unknown>
      >;
      for (const key of [
        'google_sign_in',
        'google_or_divider',
        'google_onboarding_badge',
        'google_link_heading',
      ]) {
        expect(vi['Auth']?.[key]).toBeTruthy();
        expect(en['Auth']?.[key]).toBeTruthy();
      }
    },
  );
});
