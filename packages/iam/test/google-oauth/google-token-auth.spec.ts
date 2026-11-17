import { describe, expect, it } from '@jest/globals';

import {
  COLLECTIONS,
  GoogleOAuthDomainError,
  createTestApp,
  makeCanonicalPlatformUser,
  makeCanonicalVerifiedGoogleIdentity,
} from '../../src/lib/google-oauth/shared';
import {
  C03_CONTROLLERS,
  C03_PROVIDERS,
  GoogleTokenAuthController,
  GoogleTokenAuthService,
} from '../../src/lib/google-oauth/features/google-token-auth';

const OAUTH_CLIENT_ID = '1234567890-orca-user.apps.googleusercontent.com';

function buildApp() {
  const app = createTestApp({
    controllers: C03_CONTROLLERS,
    providers: C03_PROVIDERS,
  });
  return {
    app,
    controller: app.get(GoogleTokenAuthController),
    service: app.get(GoogleTokenAuthService),
  };
}

describe('C03 Google public config', () => {
  it('exposes enabled + clientId when Google OAuth is configured', () => {
    const { controller } = buildApp();
    expect(controller.getConfig()).toEqual({
      enabled: true,
      clientId: OAUTH_CLIENT_ID,
    });
  });

  it('disables the button when no client id is configured', () => {
    const { app, controller } = buildApp();
    app.googleVerifier.setClientId(null);
    expect(controller.getConfig()).toEqual({ enabled: false, clientId: null });
  });
});

describe('C03 Google ID token verification', () => {
  it('normalizes email, full name and avatar URL', async () => {
    const { app, service } = buildApp();
    app.googleVerifier.registerValidToken(
      'google-id-token-valid',
      makeCanonicalVerifiedGoogleIdentity({
        email: '  OWNER@OrcaFashion.VN  ',
        fullName: '  Nguyễn Văn Chủ Shop  ',
        avatarUrl: 'https://lh3.googleusercontent.com/a/owner',
      }),
    );

    await expect(
      service.verifyGoogleCredential(' google-id-token-valid '),
    ).resolves.toEqual({
      googleSub: 'google-oauth2|109876543210000000001',
      email: 'owner@orcafashion.vn',
      emailVerified: true,
      fullName: 'Nguyễn Văn Chủ Shop',
      avatarUrl: 'https://lh3.googleusercontent.com/a/owner',
    });
  });

  it('drops non-https avatar URLs', async () => {
    const { app, service } = buildApp();
    app.googleVerifier.registerValidToken(
      'google-id-token-http-avatar',
      makeCanonicalVerifiedGoogleIdentity({
        avatarUrl: 'http://insecure.example/avatar.png',
      }),
    );

    const identity = await service.verifyGoogleCredential(
      'google-id-token-http-avatar',
    );
    expect(identity.avatarUrl).toBeNull();
  });

  it('rejects empty, unknown or unverified tokens with 401', async () => {
    const { service } = buildApp();
    for (const token of ['', '   ', undefined, 'unknown-token']) {
      await expect(service.verifyGoogleCredential(token)).rejects.toMatchObject(
        {
          statusCode: 401,
          code: 'AUTH.GOOGLE_TOKEN_INVALID',
        },
      );
    }
  });

  it('rejects platform staff accounts case-insensitively with 403', async () => {
    const { app, service } = buildApp();
    await app.persistence
      .collection(COLLECTIONS.PLATFORM_USERS)
      .insert(makeCanonicalPlatformUser());
    app.googleVerifier.registerValidToken(
      'google-id-token-platform',
      makeCanonicalVerifiedGoogleIdentity({
        email: 'ADMIN@ORCA-PLATFORM.VN',
      }),
    );

    await expect(
      service.verifyGoogleCredential('google-id-token-platform'),
    ).rejects.toBeInstanceOf(GoogleOAuthDomainError);
    await expect(
      service.verifyGoogleCredential('google-id-token-platform'),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'AUTH.GOOGLE_PLATFORM_ACCOUNT_FORBIDDEN',
      messageKey: 'auth.googlePlatformAccountForbidden',
    });
  });

  it('ignores soft-deleted platform staff rows', async () => {
    const { app, service } = buildApp();
    await app.persistence.collection(COLLECTIONS.PLATFORM_USERS).insert(
      makeCanonicalPlatformUser({
        email: 'admin@orca-platform.vn',
        deletedAt: '2026-11-14T00:00:00.000Z',
      }),
    );
    app.googleVerifier.registerValidToken(
      'google-id-token-deleted-platform',
      makeCanonicalVerifiedGoogleIdentity({
        email: 'admin@orca-platform.vn',
      }),
    );

    await expect(
      service.verifyGoogleCredential('google-id-token-deleted-platform'),
    ).resolves.toMatchObject({ email: 'admin@orca-platform.vn' });
  });

  it('rejects identities without a subject identifier', async () => {
    const { app, service } = buildApp();
    app.googleVerifier.registerValidToken(
      'google-id-token-empty-sub',
      makeCanonicalVerifiedGoogleIdentity({ googleSub: '   ' }),
    );

    await expect(
      service.verifyGoogleCredential('google-id-token-empty-sub'),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'AUTH.GOOGLE_TOKEN_INVALID',
    });
  });
});
