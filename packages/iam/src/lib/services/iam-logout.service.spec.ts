import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';

import { AuthClock } from '../adapters/auth-clock';
import { AuthTokens } from '../adapters/auth-tokens';
import { PasswordHasher } from '../adapters/password-hasher';
import { ACCESS_TTL_SECONDS } from '../domain/auth.types';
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
  const repository: jest.Mocked<AuthRepository> = {
    findAccounts: jest.fn(),
    createSession: jest.fn(),
    findSession: jest.fn(),
    rotateSession: jest.fn(),
    revokeSession: jest.fn().mockResolvedValue(undefined),
  };
  const blacklist: jest.Mocked<TokenBlacklist> = {
    add: jest.fn().mockResolvedValue(undefined),
    has: jest.fn().mockResolvedValue(false),
    isTenantBlacklisted: jest.fn().mockResolvedValue(false),
  };
  const claims = {
    userId: '00000000-0000-4000-8000-000000000001',
    tenantId: '00000000-0000-4000-8000-000000000002',
    sessionId: '00000000-0000-4000-8000-000000000003',
  };
  const refresh = tokens.issue(claims, 'refresh');
  const access = tokens.issue(claims, 'access');
  return {
    now,
    claims,
    refresh,
    access,
    repository,
    blacklist,
    service: new IamService(
      repository,
      new PasswordHasher(),
      tokens,
      clock,
      blacklist,
    ),
  };
}

describe('SS-348 logout and access-token invalidation', () => {
  it('revokes the verified session and blacklists a valid access token for its full lifetime', async () => {
    const h = harness();
    await h.service.logout(h.refresh, h.access);
    expect(h.repository.revokeSession).toHaveBeenCalledWith(
      h.claims,
      h.claims.sessionId,
      h.now,
    );
    expect(h.blacklist.add).toHaveBeenCalledWith(h.access, ACCESS_TTL_SECONDS);
  });

  it('still revokes the session when the supplied access token is invalid', async () => {
    const h = harness();
    await expect(
      h.service.logout(h.refresh, 'invalid-token'),
    ).resolves.toBeUndefined();
    expect(h.repository.revokeSession).toHaveBeenCalledTimes(1);
    expect(h.blacklist.add).not.toHaveBeenCalled();
  });

  it('rejects an invalid refresh token before revoking or blacklisting anything', async () => {
    const h = harness();
    await expect(
      h.service.logout('invalid-token', h.access),
    ).rejects.toMatchObject({
      code: 'AUTH.UNAUTHENTICATED',
    });
    expect(h.repository.revokeSession).not.toHaveBeenCalled();
    expect(h.blacklist.add).not.toHaveBeenCalled();
  });

  it('refuses a blacklisted access token before querying the session repository', async () => {
    const h = harness();
    await h.service.logout(h.refresh, h.access);
    h.blacklist.has.mockResolvedValue(true);
    await expect(h.service.authenticate(h.access)).rejects.toMatchObject({
      code: 'AUTH.INVALID_CREDENTIALS',
    });
    expect(h.repository.findSession).not.toHaveBeenCalled();
  });
});
