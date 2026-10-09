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
    tokens,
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

it('FE-01.01 UTC0005: A signed access token is supplied in place of the refresh token.', async () => {
  const h = harness();
  await expect(h.service.logout(h.access, h.access)).rejects.toMatchObject({
    code: 'AUTH.UNAUTHENTICATED',
  });
  expect(h.repository.revokeSession).not.toHaveBeenCalled();
  expect(h.blacklist.add).not.toHaveBeenCalled();
});
it('FE-01.01 UTC0006: Refresh token expires exactly at the fixed clock time.', async () => {
  const h = harness();
  const expired = h.tokens.issue(h.claims, 'refresh', h.now);
  await expect(h.service.logout(expired, h.access)).rejects.toMatchObject({
    code: 'AUTH.UNAUTHENTICATED',
  });
  expect(h.repository.revokeSession).not.toHaveBeenCalled();
  expect(h.blacklist.add).not.toHaveBeenCalled();
});
it('FE-01.01 UTC0007: Session revocation repository rejects with an outage.', async () => {
  const h = harness(),
    error = new Error('Synthetic repository outage');
  h.repository.revokeSession.mockRejectedValue(error);
  await expect(h.service.logout(h.refresh, h.access)).rejects.toBe(error);
  expect(h.repository.revokeSession).toHaveBeenCalledTimes(1);
  expect(h.blacklist.add).not.toHaveBeenCalled();
});
it('FE-01.01 UTC0008: Session revocation succeeds but blacklist.add rejects.', async () => {
  const h = harness();
  h.blacklist.add.mockRejectedValue(new Error('Synthetic blacklist outage'));
  await expect(h.service.logout(h.refresh, h.access)).resolves.toBeUndefined();
  expect(h.repository.revokeSession).toHaveBeenCalledTimes(1);
  expect(h.blacklist.add).toHaveBeenCalledWith(h.access, ACCESS_TTL_SECONDS);
});
it('FE-01.01 UTC0009: Valid platform refresh token has tenantId=null and no access token.', async () => {
  const h = harness(),
    claims = { ...h.claims, tenantId: null };
  await h.service.logout(h.tokens.issue(claims, 'refresh'));
  expect(h.repository.revokeSession).toHaveBeenCalledWith(
    claims,
    claims.sessionId,
    h.now,
  );
  expect(h.blacklist.add).not.toHaveBeenCalled();
});
