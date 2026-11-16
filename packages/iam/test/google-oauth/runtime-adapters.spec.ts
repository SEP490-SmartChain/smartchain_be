import { createSign, generateKeyPairSync } from 'node:crypto';

import { describe, expect, it, jest } from '@jest/globals';
import type { JsonWebKey } from 'node:crypto';

import type { PrismaService } from '@orca/db';

import {
  COLLECTIONS,
  GoogleOAuthDomainError,
  makeCanonicalTenant,
  makeCanonicalUser,
  type OutboxEventDoc,
  type RefreshTokenDoc,
  type UserDoc,
} from '../../src/lib/google-oauth/shared';
import {
  GoogleIdTokenVerifierAdapter,
  JwtGoogleOnboardingTokenAdapter,
  PrismaGoogleOAuthPersistence,
} from '../../src/lib/google-oauth/runtime';

const CLIENT_ID = '1234567890-orca-user.apps.googleusercontent.com';
const NOW_SECONDS = 1_800_000_000;

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const publicJwk = publicKey.export({ format: 'jwk' }) as JsonWebKey;
const signingJwk: JsonWebKey = {
  ...publicJwk,
  kid: 'google-test-kid',
  alg: 'RS256',
  use: 'sig',
};

interface GooglePayloadOverrides {
  readonly iss?: string;
  readonly aud?: string | readonly string[];
  readonly exp?: number;
  readonly iat?: number;
  readonly sub?: string;
  readonly email?: string;
  readonly email_verified?: boolean;
  readonly name?: string;
  readonly picture?: string;
}

function signGoogleToken(
  overrides: GooglePayloadOverrides = {},
  kid = 'google-test-kid',
): string {
  const header = Buffer.from(
    JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }),
  ).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: 'https://accounts.google.com',
      aud: CLIENT_ID,
      exp: NOW_SECONDS + 600,
      iat: NOW_SECONDS,
      sub: 'google-oauth2|109876543210000000001',
      email: 'owner@orcafashion.vn',
      email_verified: true,
      name: 'Nguyễn Văn Chủ Shop',
      picture: 'https://lh3.googleusercontent.com/a/orca-owner-avatar',
      ...overrides,
    }),
  ).toString('base64url');
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  const signature = signer.sign(privateKey).toString('base64url');
  return `${header}.${payload}.${signature}`;
}

function buildVerifier(
  fetcher = jest.fn(async () => ({ keys: [signingJwk] })),
) {
  return {
    fetcher,
    verifier: new GoogleIdTokenVerifierAdapter({
      clientId: CLIENT_ID,
      jwksFetcher: fetcher,
      nowSeconds: () => NOW_SECONDS,
    }),
  };
}

describe('C11 GoogleIdTokenVerifierAdapter', () => {
  it('verifies a valid RS256 token and exposes the public config', async () => {
    const { verifier } = buildVerifier();
    expect(verifier.getPublicConfig()).toEqual({
      enabled: true,
      clientId: CLIENT_ID,
    });

    const identity = await verifier.verifyIdToken(signGoogleToken());
    expect(identity).toEqual({
      googleSub: 'google-oauth2|109876543210000000001',
      email: 'owner@orcafashion.vn',
      emailVerified: true,
      fullName: 'Nguyễn Văn Chủ Shop',
      avatarUrl: 'https://lh3.googleusercontent.com/a/orca-owner-avatar',
    });
  });

  it('rejects expired, wrong-audience and unverified tokens', async () => {
    for (const overrides of [
      { exp: NOW_SECONDS - 1 },
      { aud: 'another-client.apps.googleusercontent.com' },
      { email_verified: false },
      { iss: 'https://evil.example.com' },
      { sub: '' },
    ] satisfies GooglePayloadOverrides[]) {
      const { verifier } = buildVerifier();
      await expect(
        verifier.verifyIdToken(signGoogleToken(overrides)),
      ).rejects.toMatchObject({
        statusCode: 401,
        code: 'AUTH.GOOGLE_TOKEN_INVALID',
      });
    }
  });

  it('rejects tampered signatures and unsupported algorithms', async () => {
    const { verifier } = buildVerifier();
    const token = signGoogleToken();
    const tampered = `${token.slice(0, -4)}AAAA`;
    await expect(verifier.verifyIdToken(tampered)).rejects.toBeInstanceOf(
      GoogleOAuthDomainError,
    );

    const header = Buffer.from(
      JSON.stringify({ alg: 'HS256', kid: 'google-test-kid' }),
    ).toString('base64url');
    const [, payload] = token.split('.');
    await expect(
      verifier.verifyIdToken(`${header}.${payload}.signature`),
    ).rejects.toMatchObject({ code: 'AUTH.GOOGLE_TOKEN_INVALID' });
  });

  it('refreshes JWKS once after a key rotation', async () => {
    const { verifier, fetcher } = buildVerifier();
    await verifier.verifyIdToken(signGoogleToken());
    expect(fetcher).toHaveBeenCalledTimes(1);

    await expect(
      verifier.verifyIdToken(signGoogleToken({}, 'rotated-kid')),
    ).rejects.toMatchObject({ code: 'AUTH.GOOGLE_TOKEN_INVALID' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('fails closed when the client id is not configured', async () => {
    const verifier = new GoogleIdTokenVerifierAdapter({
      clientId: null,
      jwksFetcher: jest.fn(async () => ({ keys: [signingJwk] })),
      nowSeconds: () => NOW_SECONDS,
    });
    expect(verifier.getPublicConfig()).toEqual({
      enabled: false,
      clientId: null,
    });
    await expect(
      verifier.verifyIdToken(signGoogleToken()),
    ).rejects.toMatchObject({ statusCode: 401 });
  });
});

describe('C11 JwtGoogleOnboardingTokenAdapter', () => {
  const secret = 'test-onboarding-secret-0123456789';
  const claims = {
    googleSub: 'google-oauth2|109876543210000000003',
    email: 'NEW.Seller@Gmail.com',
    fullName: 'Lê Thị Chủ Shop Mới',
    avatarUrl: 'https://lh3.googleusercontent.com/a/new-seller-avatar',
  };

  it('issues a 900s token that round-trips the canonical claims', () => {
    const adapter = new JwtGoogleOnboardingTokenAdapter({
      secret,
      nowSeconds: () => NOW_SECONDS,
    });
    const token = adapter.issue(claims);
    const verified = adapter.verify(token);

    expect(verified).toMatchObject({
      googleSub: claims.googleSub,
      email: 'new.seller@gmail.com',
      fullName: claims.fullName,
      avatarUrl: claims.avatarUrl,
      issuedAt: NOW_SECONDS,
      expiresAt: NOW_SECONDS + 900,
    });
  });

  it('rejects expired, tampered and foreign-secret tokens', () => {
    const adapter = new JwtGoogleOnboardingTokenAdapter({
      secret,
      nowSeconds: () => NOW_SECONDS,
    });
    const token = adapter.issue(claims);

    const later = new JwtGoogleOnboardingTokenAdapter({
      secret,
      nowSeconds: () => NOW_SECONDS + 901,
    });
    expect(() => later.verify(token)).toThrow(GoogleOAuthDomainError);

    expect(() => adapter.verify(`${token}tampered`)).toThrow(
      'Google onboarding session has expired or is invalid.',
    );
    const foreign = new JwtGoogleOnboardingTokenAdapter({
      secret: 'another-secret-0123456789',
      nowSeconds: () => NOW_SECONDS,
    });
    expect(() => foreign.verify(token)).toThrow(GoogleOAuthDomainError);
    expect(() => adapter.verify('')).toThrow(GoogleOAuthDomainError);
  });

  it('refuses a weak secret', () => {
    expect(
      () =>
        new JwtGoogleOnboardingTokenAdapter({
          secret: 'short',
        }),
    ).toThrow('at least 16 characters');
  });

  it('defers secret resolution when configured with a lazy provider', () => {
    const adapter = new JwtGoogleOnboardingTokenAdapter({
      secret: () => {
        throw new Error('secret missing');
      },
      nowSeconds: () => NOW_SECONDS,
    });
    expect(() => adapter.issue(claims)).toThrow('secret missing');

    const ready = new JwtGoogleOnboardingTokenAdapter({
      secret: () => secret,
      nowSeconds: () => NOW_SECONDS,
    });
    const token = ready.issue(claims);
    expect(ready.verify(token).googleSub).toBe(claims.googleSub);
  });
});

interface FakePrisma {
  $transaction: jest.Mock;
  $queryRaw: jest.Mock;
  $executeRaw: jest.Mock;
  user: { findMany: jest.Mock; update: jest.Mock };
  platformUser: { findMany: jest.Mock };
  tenant: { findMany: jest.Mock; create: jest.Mock; update: jest.Mock };
  tenantSetting: { findMany: jest.Mock };
  role: { findMany: jest.Mock };
  userRole: { findMany: jest.Mock };
  userToken: { findMany: jest.Mock; update: jest.Mock };
  refreshToken: { findMany: jest.Mock; create: jest.Mock };
  outboxEvent: {
    findMany: jest.Mock;
    create: jest.Mock;
    createMany: jest.Mock;
  };
}

function fakePrisma(userRow: Record<string, unknown>): FakePrisma {
  const client: FakePrisma = {
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
    user: { findMany: jest.fn(), update: jest.fn() },
    platformUser: { findMany: jest.fn() },
    tenant: { findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
    tenantSetting: { findMany: jest.fn() },
    role: { findMany: jest.fn() },
    userRole: { findMany: jest.fn() },
    userToken: { findMany: jest.fn(), update: jest.fn() },
    refreshToken: { findMany: jest.fn(), create: jest.fn() },
    outboxEvent: {
      findMany: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(),
    },
  };

  client.$transaction.mockImplementation(((
    fn: (tx: FakePrisma) => Promise<unknown>,
  ) => fn(client)) as never);
  client.$queryRaw.mockImplementation((async () => []) as never);
  client.$executeRaw.mockImplementation((async () => 0) as never);
  client.user.findMany.mockImplementation((async () => [userRow]) as never);
  client.platformUser.findMany.mockImplementation((async () => []) as never);
  client.tenant.findMany.mockImplementation((async () => []) as never);
  client.tenant.create.mockImplementation((async ({
    data,
  }: {
    data: Record<string, unknown>;
  }) => ({ ...data })) as never);
  client.tenantSetting.findMany.mockImplementation((async () => []) as never);
  client.role.findMany.mockImplementation((async () => []) as never);
  client.userRole.findMany.mockImplementation((async () => []) as never);
  client.userToken.findMany.mockImplementation((async () => []) as never);
  client.refreshToken.findMany.mockImplementation((async () => []) as never);
  client.refreshToken.create.mockImplementation((async ({
    data,
  }: {
    data: Record<string, unknown>;
  }) => ({ ...data })) as never);
  client.outboxEvent.findMany.mockImplementation((async () => []) as never);
  client.outboxEvent.createMany.mockImplementation((async () => ({
    count: 1,
  })) as never);
  return client;
}

function userRowOf(user: UserDoc): Record<string, unknown> {
  return {
    ...user,
    emailVerifiedAt: user.emailVerifiedAt
      ? new Date(user.emailVerifiedAt)
      : null,
    lastLoginAt: user.lastLoginAt ? new Date(user.lastLoginAt) : null,
    createdAt: new Date(user.createdAt),
    updatedAt: new Date(user.updatedAt),
    deletedAt: user.deletedAt ? new Date(user.deletedAt) : null,
  };
}

describe('C11 PrismaGoogleOAuthPersistence', () => {
  it('applies the pre-auth RLS email before reading users', async () => {
    const user = makeCanonicalUser();
    const db = fakePrisma(userRowOf(user));
    const persistence = new PrismaGoogleOAuthPersistence(
      db as unknown as PrismaService,
      { email: 'owner@orcafashion.vn' },
    );

    const found = await persistence
      .collection(COLLECTIONS.USERS)
      .findMany((doc) => doc.email === 'owner@orcafashion.vn');

    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      id: user.id,
      googleSub: null,
      version: 1,
      status: 'ACTIVE',
    });
    expect(db.$queryRaw).toHaveBeenCalled();
    const [sql, ...values] = db.$queryRaw.mock.calls[0] as unknown as [
      readonly string[],
      ...string[],
    ];
    expect(sql.join('?')).toContain("set_config('app.login_email'");
    expect(sql.join('?')).toContain("set_config('app.login_google_sub'");
    expect(values).toContain('owner@orcafashion.vn');
  });

  it('persists a refresh token through the Prisma delegate', async () => {
    const db = fakePrisma(userRowOf(makeCanonicalUser()));
    const persistence = new PrismaGoogleOAuthPersistence(
      db as unknown as PrismaService,
    );
    const token: RefreshTokenDoc = {
      id: '00000600-0000-4000-8000-000000000201',
      userId: '00000200-0000-4000-8000-000000000101',
      tenantId: '00000100-0000-4000-8000-000000000101',
      platformUserId: null,
      tokenHash: 'hash',
      expiresAt: '2026-11-22T14:00:00.000Z',
      revokedAt: null,
      rememberSession: true,
      createdAt: '2026-11-15T14:00:00.000Z',
      updatedAt: '2026-11-15T14:00:00.000Z',
    };

    await persistence.collection(COLLECTIONS.REFRESH_TOKENS).insert(token);
    expect(db.refreshToken.create).toHaveBeenCalledTimes(1);
    const createArgs = db.refreshToken.create.mock.calls[0]?.[0] as unknown as {
      data: Record<string, unknown>;
    };
    expect(createArgs.data).toMatchObject({
      id: token.id,
      tokenHash: 'hash',
      rememberSession: true,
    });
    expect(createArgs.data['expiresAt']).toBeInstanceOf(Date);
  });

  it('binds seller RLS context inside runInTransaction', async () => {
    const user = makeCanonicalUser();
    const db = fakePrisma(userRowOf(user));
    const persistence = new PrismaGoogleOAuthPersistence(
      db as unknown as PrismaService,
    );

    await persistence.runInTransaction(
      `google-login:${user.id}`,
      async (tx) => {
        await tx
          .collection(COLLECTIONS.USERS)
          .findMany((doc) => doc.tenantId === user.tenantId);
      },
    );

    const calls = db.$queryRaw.mock.calls as unknown as Array<
      [readonly string[], ...string[]]
    >;
    const transactionCall = calls.find(([sql]) =>
      sql.join('?').includes("set_config('app.seller_user'"),
    );
    expect(transactionCall).toBeDefined();
    expect(transactionCall?.[3]).toBe('TENANT');
    expect(transactionCall?.[4]).toBe(user.id);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it('updates the optimistic version on the user row', async () => {
    const user = makeCanonicalUser();
    const row = userRowOf(user);
    const db = fakePrisma(row);
    db.user.update.mockImplementation((async ({
      where,
      data,
    }: {
      where: { id: string };
      data: Record<string, unknown>;
    }) => ({
      ...row,
      ...data,
      id: where.id,
    })) as never);
    const persistence = new PrismaGoogleOAuthPersistence(
      db as unknown as PrismaService,
    );

    const updated = await persistence
      .collection(COLLECTIONS.USERS)
      .update(user.id, (current) => ({
        ...current,
        googleSub: 'google-oauth2|1',
        version: current.version + 1,
      }));

    expect(updated.googleSub).toBe('google-oauth2|1');
    expect(updated.version).toBe(2);
    const updateArgs = db.user.update.mock.calls[0]?.[0] as unknown as {
      data: Record<string, unknown>;
    };
    expect(updateArgs.data).toMatchObject({
      googleSub: 'google-oauth2|1',
      version: 2,
    });
  });

  it('scopes reads with the verified Google identity (RLS)', async () => {
    const db = fakePrisma(userRowOf(makeCanonicalUser()));
    const persistence = new PrismaGoogleOAuthPersistence(
      db as unknown as PrismaService,
    );
    const scoped = persistence.forLoginIdentity({
      email: 'owner@orcafashion.vn',
      googleSub: 'google-oauth2|109876543210000000001',
      tenantId: '00000100-0000-4000-8000-000000000101',
      sellerUserId: '00000200-0000-4000-8000-000000000101',
    });

    await scoped.collection(COLLECTIONS.USERS).findMany(() => true);

    const [sql, ...values] = db.$queryRaw.mock.calls[0] as unknown as [
      readonly string[],
      ...string[],
    ];
    expect(values).toContain('owner@orcafashion.vn');
    expect(values).toContain('google-oauth2|109876543210000000001');
    expect(values).toContain('00000100-0000-4000-8000-000000000101');
    expect(sql.join('?')).toContain("set_config('app.login_tax_id'");
  });

  it('sets auth.google_oauth.onboarding and app.login_tax_id for onboarding transactions', async () => {
    const db = fakePrisma(userRowOf(makeCanonicalUser()));
    const persistence = new PrismaGoogleOAuthPersistence(
      db as unknown as PrismaService,
    ).forLoginIdentity({
      email: 'new.seller@gmail.com',
      googleSub: 'google-oauth2|new-sub',
      taxId: '0312345678',
    });

    await persistence.runInTransaction('reg:new.seller@gmail.com', async () => {
      return true;
    });

    const [, ...values] = db.$queryRaw.mock.calls[0] as unknown as [
      readonly string[],
      ...string[],
    ];
    expect(values).toContain('new.seller@gmail.com');
    expect(values).toContain('google-oauth2|new-sub');
    expect(values).toContain('auth.google_oauth.onboarding');
    expect(values).toContain('0312345678');
  });

  it('binds app.current_tenant right after inserting a tenant', async () => {
    const tenant = makeCanonicalTenant();
    const row = {
      ...tenant,
      createdAt: new Date(tenant.createdAt),
      updatedAt: new Date(tenant.updatedAt),
      deletedAt: null,
    };
    const db = fakePrisma(userRowOf(makeCanonicalUser()));
    db.tenant.create.mockImplementation((async () => row) as never);
    const persistence = new PrismaGoogleOAuthPersistence(
      db as unknown as PrismaService,
    );

    await persistence.collection(COLLECTIONS.TENANTS).insert(tenant);

    const calls = db.$executeRaw.mock.calls as unknown as Array<
      [readonly string[], ...string[]]
    >;
    const bind = calls.find(([, tenantId]) => tenantId === tenant.id);
    expect(bind).toBeDefined();
    expect(bind?.[0].join('?')).toContain("set_config('app.current_tenant'");
  });

  it('inserts outbox events with createMany (RLS blocks INSERT ... RETURNING)', async () => {
    const db = fakePrisma(userRowOf(makeCanonicalUser()));
    const persistence = new PrismaGoogleOAuthPersistence(
      db as unknown as PrismaService,
    );
    const event: OutboxEventDoc = {
      id: '00000700-0000-4000-8000-000000000101',
      tenantId: '00000100-0000-4000-8000-000000000101',
      aggregateType: 'user',
      aggregateId: '00000200-0000-4000-8000-000000000101',
      type: 'user.google_linked',
      payloadJson: JSON.stringify({ via: 'google' }),
      createdAt: '2026-11-15T14:00:00.000Z',
    };

    const stored = await persistence
      .collection(COLLECTIONS.OUTBOX_EVENTS)
      .insert(event);

    expect(stored).toEqual(event);
    expect(db.outboxEvent.createMany).toHaveBeenCalledTimes(1);
    expect(db.outboxEvent.create).not.toHaveBeenCalled();
    const args = db.outboxEvent.createMany.mock.calls[0]?.[0] as unknown as {
      data: Array<Record<string, unknown>>;
    };
    expect(args.data[0]).toMatchObject({
      id: event.id,
      type: 'user.google_linked',
      payload: { via: 'google' },
    });
  });

  it('resolves soft-deleted tenants without filtering them out', async () => {
    const tenant = makeCanonicalTenant({
      status: 'SUSPENDED',
      deletedAt: '2026-11-14T00:00:00.000Z',
    });
    const db = fakePrisma(userRowOf(makeCanonicalUser()));
    db.tenant.findMany.mockResolvedValue([
      {
        ...tenant,
        createdAt: new Date(tenant.createdAt),
        updatedAt: new Date(tenant.updatedAt),
        deletedAt: new Date(tenant.deletedAt ?? ''),
      },
    ] as never);
    const persistence = new PrismaGoogleOAuthPersistence(
      db as unknown as PrismaService,
    );

    const found = await persistence
      .collection(COLLECTIONS.TENANTS)
      .findById(tenant.id);
    expect(found).toMatchObject({
      status: 'SUSPENDED',
      serviceStatus: 'ACTIVE',
      deletedAt: '2026-11-14T00:00:00.000Z',
    });
  });
});
