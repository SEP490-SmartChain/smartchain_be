import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';

import { AuthClock } from '../adapters/auth-clock';
import { AuthTokens } from '../adapters/auth-tokens';
import { PasswordHasher } from '../adapters/password-hasher';
import { forbidden, unauthenticated } from '../domain/auth.errors';
import type { AuthProfile } from '../domain/auth.types';
import type { TokenBlacklist } from '../ports/token-blacklist.port';
import type { AuthRepository } from '../repositories/auth.repository';
import { IamService } from './iam.service';

function harness() {
  const now = new Date('2026-10-09T00:00:00Z');
  const clock = new AuthClock();
  jest.spyOn(clock, 'now').mockReturnValue(now);
  const tokens = new AuthTokens(
    new ConfigService({
      JWT_ACCESS_SECRET: 'test-only-access-key-at-least-32-bytes',
      JWT_REFRESH_SECRET: 'test-only-refresh-key-at-least-32-bytes',
    }),
    clock,
  );
  const claims = {
    userId: '00000000-0000-4000-8000-000000000001',
    tenantId: '00000000-0000-4000-8000-000000000002',
    sessionId: '00000000-0000-4000-8000-000000000003',
  };
  const user: AuthProfile = {
    userId: claims.userId,
    tenantId: claims.tenantId,
    actorScope: 'TENANT',
    email: 'seller@example.test',
    fullName: 'Synthetic Seller',
    phone: null,
    avatarUrl: null,
    roles: ['SELLER_OWNER'],
    permissions: [],
  };
  const repository: jest.Mocked<AuthRepository> = {
    findAccounts: jest.fn(),
    createSession: jest.fn(),
    findSession: jest.fn(),
    rotateSession: jest.fn(),
    revokeSession: jest.fn(),
  };
  const session = {
    id: claims.sessionId,
    tokenHash: '',
    rememberSession: false,
    expiresAt: new Date(now.getTime() + 100000),
  };
  repository.findSession.mockResolvedValue({ user, session });
  const blacklist: jest.Mocked<TokenBlacklist> = {
    add: jest.fn(),
    has: jest.fn().mockResolvedValue(false),
    isTenantBlacklisted: jest.fn().mockResolvedValue(false),
  };
  const service = new IamService(
    repository,
    new PasswordHasher(),
    tokens,
    clock,
    blacklist,
  );
  return {
    now,
    claims,
    user,
    session,
    repository,
    blacklist,
    tokens,
    service,
    access: tokens.issue(claims, 'access'),
  };
}

describe('FE-01.02 IamService.authenticate', () => {
  it('UTC0001 refuses a blacklisted token before reading a session', async () => {
    const h = harness();
    h.blacklist.has.mockResolvedValue(true);
    const verify = jest.spyOn(h.tokens, 'verify');
    await expect(h.service.authenticate(h.access)).rejects.toMatchObject({
      code: 'AUTH.INVALID_CREDENTIALS',
    });
    expect(verify).not.toHaveBeenCalled();
    expect(h.repository.findSession).not.toHaveBeenCalled();
  });
  it('UTC0002 returns the current tenant principal and verified session id', async () => {
    const h = harness();
    await expect(h.service.authenticate(h.access)).resolves.toEqual({
      ...h.user,
      sessionId: h.claims.sessionId,
    });
    expect(h.repository.findSession).toHaveBeenCalledWith(
      expect.objectContaining(h.claims),
      h.claims.sessionId,
      h.now,
    );
    expect(h.blacklist.isTenantBlacklisted).toHaveBeenCalledWith(
      h.claims.tenantId,
    );
  });
  it('UTC0003 returns a platform principal without a tenant blacklist lookup', async () => {
    const h = harness();
    const user: AuthProfile = {
      ...h.user,
      tenantId: null,
      actorScope: 'PLATFORM',
      roles: ['ORCA_ADMIN'],
    };
    h.repository.findSession.mockResolvedValue({ user, session: h.session });
    const access = h.tokens.issue({ ...h.claims, tenantId: null }, 'access');
    await expect(h.service.authenticate(access)).resolves.toEqual({
      ...user,
      sessionId: h.claims.sessionId,
    });
    expect(h.blacklist.isTenantBlacklisted).not.toHaveBeenCalled();
  });
  it('UTC0004 refuses a suspended tenant before reading a session', async () => {
    const h = harness();
    h.blacklist.isTenantBlacklisted.mockResolvedValue(true);
    await expect(h.service.authenticate(h.access)).rejects.toMatchObject({
      code: 'AUTH.ACCOUNT_SUSPENDED',
    });
    expect(h.repository.findSession).not.toHaveBeenCalled();
  });
  it('UTC0005 rechecks the session and rejects a role revoked after the first request', async () => {
    const h = harness();
    await expect(h.service.authenticate(h.access)).resolves.toMatchObject({
      roles: ['SELLER_OWNER'],
    });
    h.repository.findSession.mockRejectedValue(forbidden());
    await expect(h.service.authenticate(h.access)).rejects.toMatchObject({
      code: 'AUTH.FORBIDDEN',
    });
    expect(h.repository.findSession).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['UTC0006', 'malformed'],
    ['UTC0007', 'tampered'],
    ['UTC0008', 'expired'],
    ['UTC0009', 'refresh'],
  ] as const)(
    '%s refuses %s tokens before accessing tenant or session records',
    async (_caseId, kind) => {
      const h = harness();
      const access =
        kind === 'malformed'
          ? 'not-a-jwt'
          : kind === 'tampered'
            ? `${h.access}tampered`
            : kind === 'expired'
              ? h.tokens.issue(h.claims, 'access', h.now)
              : h.tokens.issue(h.claims, 'refresh');
      await expect(h.service.authenticate(access)).rejects.toMatchObject({
        code: 'AUTH.UNAUTHENTICATED',
      });
      expect(h.blacklist.isTenantBlacklisted).not.toHaveBeenCalled();
      expect(h.repository.findSession).not.toHaveBeenCalled();
    },
  );
  it('UTC0010 propagates a rejected missing or revoked session', async () => {
    const h = harness();
    const rejection = unauthenticated();
    h.repository.findSession.mockRejectedValue(rejection);
    await expect(h.service.authenticate(h.access)).rejects.toBe(rejection);
    expect(h.repository.findSession).toHaveBeenCalledTimes(1);
  });
  it('UTC0011 fails closed when the token blacklist lookup fails', async () => {
    const h = harness();
    const rejection = new Error('Synthetic blacklist outage');
    h.blacklist.has.mockRejectedValue(rejection);
    await expect(h.service.authenticate(h.access)).rejects.toBe(rejection);
    expect(h.repository.findSession).not.toHaveBeenCalled();
    expect(h.blacklist.isTenantBlacklisted).not.toHaveBeenCalled();
  });
  it('UTC0012 fails closed when the tenant suspension lookup fails', async () => {
    const h = harness();
    const rejection = new Error('Synthetic tenant status outage');
    h.blacklist.isTenantBlacklisted.mockRejectedValue(rejection);
    await expect(h.service.authenticate(h.access)).rejects.toBe(rejection);
    expect(h.repository.findSession).not.toHaveBeenCalled();
  });
});
