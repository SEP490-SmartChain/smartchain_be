import { describe, expect, it } from '@jest/globals';

import {
  CANONICAL_GOOGLE_IDS,
  COLLECTIONS,
  createTestApp,
  makeCanonicalTenantActor,
  makeCanonicalVerifiedGoogleIdentity,
  seedCanonicalGoogleAuthScenario,
  type OutboxEventDoc,
} from '../../src/lib/google-oauth/shared';
import {
  C06_CONTROLLERS,
  C06_PROVIDERS,
  GoogleAccountLinkingController,
  GoogleAccountLinkingService,
} from '../../src/lib/google-oauth/features/google-account-linking';

const NOW_ISO = '2026-11-15T14:00:00.000Z';
const LINK_TOKEN = 'google-id-token-link';

function buildApp() {
  const app = createTestApp({
    controllers: C06_CONTROLLERS,
    providers: C06_PROVIDERS,
    nowIso: NOW_ISO,
  });
  return {
    app,
    controller: app.get(GoogleAccountLinkingController),
    service: app.get(GoogleAccountLinkingService),
  };
}

describe('C06 Google account linking', () => {
  it('links a Google identity to the signed-in tenant user', async () => {
    const { app, controller } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    app.googleVerifier.registerValidToken(
      LINK_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );

    const result = await controller.link(
      makeCanonicalTenantActor({ roles: ['SELLER_OWNER'] }),
      { idToken: LINK_TOKEN, expectedUserVersion: 1 },
    );

    expect(result).toEqual({
      userId: scenario.ownerUser.id,
      tenantId: scenario.tenant.id,
      email: 'owner@orcafashion.vn',
      googleSubLinked: true,
      linkedAt: NOW_ISO,
      version: 2,
    });

    const user = await app.persistence
      .collection(COLLECTIONS.USERS)
      .findById(scenario.ownerUser.id);
    expect(user).toMatchObject({
      googleSub: CANONICAL_GOOGLE_IDS.GOOGLE_SUB_OWNER,
      avatarUrl: 'https://lh3.googleusercontent.com/a/orca-owner-avatar',
      version: 2,
      updatedAt: NOW_ISO,
    });

    const events = await app.persistence
      .collection(COLLECTIONS.OUTBOX_EVENTS)
      .findMany(() => true);
    expect(events.map((event: OutboxEventDoc) => event.type)).toEqual([
      'user.google_linked',
    ]);
    expect(JSON.parse(events[0]?.payloadJson ?? '{}')).toMatchObject({
      userId: scenario.ownerUser.id,
      via: 'google',
    });
  });

  it('keeps an existing avatar when linking', async () => {
    const { app, controller } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    await app.persistence
      .collection(COLLECTIONS.USERS)
      .update(scenario.ownerUser.id, (current) => ({
        ...current,
        avatarUrl: 'https://cdn.orca.vn/avatars/owner.png',
      }));
    app.googleVerifier.registerValidToken(
      LINK_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );

    const result = await controller.link(makeCanonicalTenantActor(), {
      idToken: LINK_TOKEN,
    });
    expect(result.version).toBe(2);
    expect(
      await app.persistence
        .collection(COLLECTIONS.USERS)
        .findById(scenario.ownerUser.id),
    ).toMatchObject({ avatarUrl: 'https://cdn.orca.vn/avatars/owner.png' });
  });

  it('is idempotent when the same googleSub is already linked', async () => {
    const { app, controller } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    await app.persistence
      .collection(COLLECTIONS.USERS)
      .update(scenario.ownerUser.id, (current) => ({
        ...current,
        googleSub: CANONICAL_GOOGLE_IDS.GOOGLE_SUB_OWNER,
      }));
    app.googleVerifier.registerValidToken(
      LINK_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );

    const result = await controller.link(makeCanonicalTenantActor(), {
      idToken: LINK_TOKEN,
    });
    expect(result.version).toBe(2);
  });

  it('blocks platform principals with 403', async () => {
    const { service } = buildApp();
    await expect(
      service.linkAccount(
        makeCanonicalTenantActor({
          actorScope: 'PLATFORM',
          tenantId: null,
        }),
        { idToken: LINK_TOKEN },
      ),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'AUTH.GOOGLE_PLATFORM_ACCOUNT_FORBIDDEN',
    });
  });

  it('rejects a Google email that differs from the signed-in email', async () => {
    const { app, service } = buildApp();
    await seedCanonicalGoogleAuthScenario(app.persistence);
    app.googleVerifier.registerValidToken(
      LINK_TOKEN,
      makeCanonicalVerifiedGoogleIdentity({ email: 'other.person@gmail.com' }),
    );

    await expect(
      service.linkAccount(makeCanonicalTenantActor(), { idToken: LINK_TOKEN }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTH.GOOGLE_IDENTITY_CONFLICT',
    });
  });

  it('rejects a googleSub owned by another user', async () => {
    const { app, service } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    await app.persistence
      .collection(COLLECTIONS.USERS)
      .update(scenario.pendingStaffUser.id, (current) => ({
        ...current,
        googleSub: CANONICAL_GOOGLE_IDS.GOOGLE_SUB_OWNER,
      }));
    app.googleVerifier.registerValidToken(
      LINK_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );

    await expect(
      service.linkAccount(makeCanonicalTenantActor(), { idToken: LINK_TOKEN }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTH.GOOGLE_IDENTITY_CONFLICT',
    });
  });

  it('rejects re-linking an account that already has another googleSub', async () => {
    const { app, service } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    await app.persistence
      .collection(COLLECTIONS.USERS)
      .update(scenario.ownerUser.id, (current) => ({
        ...current,
        googleSub: 'google-oauth2|old-subject',
      }));
    app.googleVerifier.registerValidToken(
      LINK_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );

    await expect(
      service.linkAccount(makeCanonicalTenantActor(), { idToken: LINK_TOKEN }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTH.GOOGLE_IDENTITY_CONFLICT',
    });
  });

  it('rejects stale expectedUserVersion with 409', async () => {
    const { app, service } = buildApp();
    await seedCanonicalGoogleAuthScenario(app.persistence);
    app.googleVerifier.registerValidToken(
      LINK_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );

    await expect(
      service.linkAccount(makeCanonicalTenantActor(), {
        idToken: LINK_TOKEN,
        expectedUserVersion: 0,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'AUTH.VERSION_CONFLICT',
    });
  });

  it('rejects locked or unknown accounts with 403', async () => {
    const { app, service } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    app.googleVerifier.registerValidToken(
      LINK_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );

    await app.persistence
      .collection(COLLECTIONS.USERS)
      .update(scenario.ownerUser.id, (current) => ({
        ...current,
        status: 'LOCKED',
      }));
    await expect(
      service.linkAccount(makeCanonicalTenantActor(), { idToken: LINK_TOKEN }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'AUTH.ACCOUNT_SUSPENDED',
    });

    await expect(
      service.linkAccount(
        makeCanonicalTenantActor({
          userId: '00000200-0000-4000-8000-000000000999',
        }),
        { idToken: LINK_TOKEN },
      ),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'AUTH.ACCOUNT_SUSPENDED',
    });
  });

  it('rejects empty or unknown Google tokens with 401', async () => {
    const { service } = buildApp();
    await expect(
      service.linkAccount(makeCanonicalTenantActor(), { idToken: '  ' }),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'AUTH.GOOGLE_TOKEN_INVALID',
    });
    await expect(
      service.linkAccount(makeCanonicalTenantActor(), { idToken: 'bad-token' }),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: 'AUTH.GOOGLE_TOKEN_INVALID',
    });
    await expect(
      service.linkAccount(makeCanonicalTenantActor(), {
        idToken: LINK_TOKEN,
        expectedUserVersion: '1' as unknown as number,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'AUTH.INVALID_GOOGLE_PAYLOAD',
    });
  });

  it('enforces expectedUserVersion atomically inside the transaction lock', async () => {
    const { app, service } = buildApp();
    const scenario = await seedCanonicalGoogleAuthScenario(app.persistence);
    app.googleVerifier.registerValidToken(
      LINK_TOKEN,
      makeCanonicalVerifiedGoogleIdentity(),
    );

    const [first, second] = await Promise.allSettled([
      service.linkAccount(makeCanonicalTenantActor(), {
        idToken: LINK_TOKEN,
        expectedUserVersion: scenario.ownerUser.version,
      }),
      service.linkAccount(makeCanonicalTenantActor(), {
        idToken: LINK_TOKEN,
        expectedUserVersion: scenario.ownerUser.version,
      }),
    ]);

    expect(first.status).toBe('fulfilled');
    expect(second.status).toBe('rejected');
    if (second.status === 'rejected') {
      expect(second.reason).toMatchObject({
        statusCode: 409,
        code: 'AUTH.VERSION_CONFLICT',
      });
    }
  });
});
