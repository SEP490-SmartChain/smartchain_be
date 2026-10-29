import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';

import { AuthClock } from '../adapters/auth-clock';
import { AuthTokens } from '../adapters/auth-tokens';
import { PasswordHasher } from '../adapters/password-hasher';
import { forbidden } from '../domain/auth.errors';
import type { AuthOwner, AuthProfile, AuthSession } from '../domain/auth.types';
import { AuthRepository } from '../repositories/auth.repository';
import { IamService } from './iam.service';

const owner: AuthOwner = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
};
const user: AuthProfile = {
  ...owner,
  actorScope: 'TENANT',
  email: 'staff@example.test',
  fullName: 'Test Staff',
  phone: '0901234567',
  avatarUrl: 'https://cdn.example.test/avatar.webp',
  roles: ['DISPATCHER'],
  permissions: ['orders.read'],
};
const now = new Date('2026-09-06T00:00:00Z');

function sessionFixture(): AuthSession {
  return {
    id: '00000000-0000-4000-8000-000000000004',
    tokenHash: '',
    expiresAt: new Date(now.getTime() + 100000),
    rememberSession: false,
  };
}

function harness() {
  const repository: jest.Mocked<AuthRepository> = {
    findAccounts: jest.fn(),
    createSession: jest.fn(),
    findSession: jest.fn(),
    rotateSession: jest.fn(),
    revokeSession: jest.fn(),
  };
  const passwords = new PasswordHasher();
  jest.spyOn(passwords, 'verify').mockResolvedValue(true);
  const clock = new AuthClock();
  jest.spyOn(clock, 'now').mockReturnValue(now);
  const tokens = new AuthTokens(
    new ConfigService({
      JWT_ACCESS_SECRET: 'test-only-access-key-at-least-32-bytes',
      JWT_REFRESH_SECRET: 'test-only-refresh-key-at-least-32-bytes',
    }),
    clock,
  );
  repository.findAccounts.mockResolvedValue([
    { ...owner, passwordHash: 'test-hash' },
  ]);
  repository.createSession.mockResolvedValue(user);
  const blacklist = {
    add: jest.fn(),
    has: jest.fn().mockResolvedValue(false),
    isTenantBlacklisted: jest.fn().mockResolvedValue(false),
  };
  return {
    repository,
    passwords,
    clock,
    tokens,
    blacklist,
    service: new IamService(
      repository,
      passwords,
      tokens,
      clock,
      blacklist as any,
    ),
  };
}

describe('IamService', () => {
  it('returns a safe identity and short-lived access token when credentials match', async () => {
    const h = harness();

    const result = await h.service.login({
      email: user.email,
      password: 'TestOnly!42',
      rememberSession: true,
    });

    expect(result.user).toEqual(user);
    expect(result.expiresIn).toBe(900);
    expect(result.expiresAt.getTime() - now.getTime()).toBe(7 * 86400000);
    expect(h.tokens.verify(result.accessToken, 'access')).toMatchObject(owner);
    expect(h.repository.createSession).toHaveBeenCalledWith(
      expect.objectContaining(owner),
      expect.objectContaining({
        tokenHash: h.tokens.hash(result.refreshToken),
        rememberSession: true,
      }),
      now,
    );
    expect(JSON.stringify(result.user)).not.toContain('test-hash');
  });

  it('bounds an explicitly short automation session to the existing 15-minute access lifetime', async () => {
    const h = harness();
    const result = await h.service.login({
      email: user.email,
      password: 'TestOnly!42',
      rememberSession: false,
      shortSession: true,
    });
    expect(result.expiresIn).toBe(900);
    expect(result.expiresAt.getTime() - now.getTime()).toBe(900000);
    expect(h.tokens.verify(result.refreshToken, 'refresh').sessionId).toBe(
      h.tokens.verify(result.accessToken, 'access').sessionId,
    );
    expect(h.repository.createSession).toHaveBeenCalledWith(
      expect.objectContaining(owner),
      expect.objectContaining({ expiresAt: result.expiresAt }),
      now,
    );
    jest
      .spyOn(h.clock, 'now')
      .mockReturnValue(new Date(now.getTime() + 900001));
    expect(() => h.tokens.verify(result.accessToken, 'access')).toThrow();
    expect(() => h.tokens.verify(result.refreshToken, 'refresh')).toThrow();
  });

  it('rejects with AUTH.INVALID_CREDENTIALS when the password is incorrect without creating a session', async () => {
    const h = harness();
    h.passwords.verify = jest.fn().mockResolvedValue(false);

    await expect(
      h.service.login({
        email: user.email,
        password: 'incorrect!',
        rememberSession: false,
      }),
    ).rejects.toMatchObject({ code: 'AUTH.INVALID_CREDENTIALS' });

    expect(h.repository.createSession).not.toHaveBeenCalled();
  });

  it('rejects with the same generic error when the email is unknown and performs password work', async () => {
    const h = harness();
    h.repository.findAccounts.mockResolvedValue([]);

    await expect(
      h.service.login({
        email: user.email,
        password: 'incorrect!',
        rememberSession: false,
      }),
    ).rejects.toMatchObject({ code: 'AUTH.INVALID_CREDENTIALS' });

    expect(h.passwords.verify).toHaveBeenCalledWith(undefined, 'incorrect!');
    expect(h.repository.createSession).not.toHaveBeenCalled();
  });

  it('rejects with AUTH.WORKSPACE_REQUIRED when credentials match multiple workspace accounts', async () => {
    const h = harness();
    h.repository.findAccounts.mockResolvedValue([
      { ...owner, passwordHash: 'hash' },
      {
        ...owner,
        tenantId: '00000000-0000-4000-8000-000000000003',
        passwordHash: 'hash',
      },
    ]);

    await expect(
      h.service.login({
        email: user.email,
        password: 'TestOnly!42',
        rememberSession: false,
      }),
    ).rejects.toMatchObject({ code: 'AUTH.WORKSPACE_REQUIRED' });

    expect(h.repository.createSession).not.toHaveBeenCalled();
  });

  it('rotates the refresh hash without extending the original session expiry', async () => {
    const h = harness();
    const session: AuthSession = {
      id: '00000000-0000-4000-8000-000000000004',
      tokenHash: '',
      expiresAt: new Date(now.getTime() + 100000),
      rememberSession: false,
    };
    const oldToken = h.tokens.issue(
      { ...owner, sessionId: session.id },
      'refresh',
      session.expiresAt,
    );
    h.repository.findSession.mockResolvedValue({ user, session });
    h.repository.rotateSession.mockResolvedValue({ user, session });

    const result = await h.service.refresh(oldToken);

    expect(result.refreshToken).not.toBe(oldToken);
    expect(result.expiresAt).toEqual(session.expiresAt);
    expect(h.repository.rotateSession).toHaveBeenCalledWith(
      expect.objectContaining(owner),
      session.id,
      h.tokens.hash(oldToken),
      h.tokens.hash(result.refreshToken),
      now,
    );
  });

  it('revokes only the verified session owner when logging out', async () => {
    const h = harness();
    const claims = {
      ...owner,
      sessionId: '00000000-0000-4000-8000-000000000004',
    };
    const token = h.tokens.issue(
      claims,
      'refresh',
      new Date(now.getTime() + 100000),
    );

    await h.service.logout(token);

    expect(h.repository.revokeSession).toHaveBeenCalledWith(
      claims,
      claims.sessionId,
      now,
    );
  });

  it('rejects access when the tenant is suspended or blacklisted', async () => {
    const h = harness();
    h.blacklist.isTenantBlacklisted.mockResolvedValue(true);
    const accessToken = h.tokens.issue(
      { ...owner, sessionId: '00000000-0000-4000-8000-000000000003' },
      'access',
    );

    await expect(h.service.authenticate(accessToken)).rejects.toMatchObject({
      code: 'AUTH.ACCOUNT_SUSPENDED',
    });
  });

  it('reports TENANT scope for a workspace owner row', async () => {
    const h = harness();
    const session = sessionFixture();
    h.repository.findSession.mockResolvedValue({ user, session });
    const accessToken = h.tokens.issue(
      { ...owner, sessionId: session.id },
      'access',
    );

    const principal = await h.service.authenticate(accessToken);

    expect(principal.actorScope).toBe('TENANT');
    expect(principal.tenantId).toBe(owner.tenantId);
  });

  it('reports PLATFORM scope with a null tenant for a platform owner row', async () => {
    const h = harness();
    const session = sessionFixture();
    const platformUser: AuthProfile = {
      ...user,
      tenantId: null,
      actorScope: 'PLATFORM',
      roles: ['ORCA_ADMIN'],
      permissions: [],
    };
    h.repository.findSession.mockResolvedValue({
      user: platformUser,
      session,
    });
    const accessToken = h.tokens.issue(
      { userId: platformUser.userId, tenantId: null, sessionId: session.id },
      'access',
    );

    const principal = await h.service.authenticate(accessToken);

    expect(principal.actorScope).toBe('PLATFORM');
    expect(principal.tenantId).toBeNull();
  });

  it('re-reads the owner row on every request so a revoked role denies the next one', async () => {
    const h = harness();
    const session = sessionFixture();
    h.repository.findSession
      .mockResolvedValueOnce({ user, session })
      .mockRejectedValueOnce(forbidden());
    const accessToken = h.tokens.issue(
      { ...owner, sessionId: session.id },
      'access',
    );

    const first = await h.service.authenticate(accessToken);

    expect(first.roles).toEqual(['DISPATCHER']);
    await expect(h.service.authenticate(accessToken)).rejects.toMatchObject({
      code: 'AUTH.FORBIDDEN',
    });
    expect(h.repository.findSession).toHaveBeenCalledTimes(2);
  });
});

describe('AuthTokens', () => {
  it('rejects expired, tampered and wrong-kind tokens', () => {
    const h = harness();
    const claims = {
      ...owner,
      sessionId: '00000000-0000-4000-8000-000000000004',
    };
    const expired = h.tokens.issue(
      claims,
      'access',
      new Date(now.getTime() - 1000),
    );
    const valid = h.tokens.issue(claims, 'access');

    for (const token of [expired, `${valid}tampered`, 'not-a-jwt'])
      expect(() => h.tokens.verify(token, 'access')).toThrow(
        expect.objectContaining({ code: 'AUTH.UNAUTHENTICATED' }),
      );
    expect(() => h.tokens.verify(valid, 'refresh')).toThrow(
      expect.objectContaining({ code: 'AUTH.UNAUTHENTICATED' }),
    );
  });
});

describe('PasswordHasher', () => {
  it('verifies Argon2id hashes and rejects a different password or absent account', async () => {
    const hasher = new PasswordHasher();
    const hash = await hasher.hash('TestOnly!42');

    expect(hash).toMatch(/^\$argon2id\$/);
    await expect(hasher.verify(hash, 'TestOnly!42')).resolves.toBe(true);
    await expect(hasher.verify(hash, 'AnotherPassword!')).resolves.toBe(false);
    await expect(
      hasher.verify(undefined, 'not-an-account-password'),
    ).resolves.toBe(false);
  }, 30_000);
});
