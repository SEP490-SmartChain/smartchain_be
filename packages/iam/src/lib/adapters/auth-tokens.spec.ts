import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';
import jwt from 'jsonwebtoken';

import {
  AUTH_CLAIM_VERSION,
  AUTH_ISSUER,
  type TokenClaims,
} from '../domain/auth.types';
import { AuthClock } from './auth-clock';
import { AuthTokens } from './auth-tokens';

const ACCESS_SECRET = 'test-only-access-key-at-least-32-bytes';
const REFRESH_SECRET = 'test-only-refresh-key-at-least-32-bytes';
const now = new Date('2026-09-30T00:00:00Z');
const nowSeconds = Math.floor(now.getTime() / 1000);
const tenantClaims: TokenClaims = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  sessionId: '00000000-0000-4000-8000-000000000003',
};
const platformClaims: TokenClaims = {
  userId: '00000000-0000-4000-8000-000000000004',
  tenantId: null,
  sessionId: '00000000-0000-4000-8000-000000000005',
};

function harness(): AuthTokens {
  const clock = new AuthClock();
  jest.spyOn(clock, 'now').mockReturnValue(now);
  return new AuthTokens(
    new ConfigService({
      JWT_ACCESS_SECRET: ACCESS_SECRET,
      JWT_REFRESH_SECRET: REFRESH_SECRET,
    }),
    clock,
  );
}

function signAccess(
  payload: Record<string, unknown>,
  overrides: jwt.SignOptions = {},
): string {
  return jwt.sign(payload, ACCESS_SECRET, {
    algorithm: 'HS256',
    issuer: AUTH_ISSUER,
    audience: 'orca:access',
    ...overrides,
  });
}

function v2Payload(claims: TokenClaims): Record<string, unknown> {
  return {
    sub: claims.userId,
    tenantId: claims.tenantId,
    actorScope: claims.tenantId === null ? 'PLATFORM' : 'TENANT',
    claimVersion: AUTH_CLAIM_VERSION,
    sid: claims.sessionId,
    kind: 'access',
    iat: nowSeconds,
    exp: nowSeconds + 900,
  };
}

describe('AuthTokens v2 contract', () => {
  it('issues a tenant access token with actorScope, claimVersion and ORCA issuer/audience', () => {
    const tokens = harness();

    const token = tokens.issue(tenantClaims, 'access');

    expect(jwt.decode(token)).toMatchObject({
      iss: AUTH_ISSUER,
      aud: 'orca:access',
      actorScope: 'TENANT',
      claimVersion: AUTH_CLAIM_VERSION,
      sub: tenantClaims.userId,
      tenantId: tenantClaims.tenantId,
    });
    expect(tokens.verify(token, 'access')).toEqual(tenantClaims);
  });

  it('issues a platform token scoped PLATFORM with a null tenant', () => {
    const tokens = harness();

    const token = tokens.issue(platformClaims, 'access');

    expect(jwt.decode(token)).toMatchObject({
      actorScope: 'PLATFORM',
      claimVersion: AUTH_CLAIM_VERSION,
      tenantId: null,
    });
    expect(tokens.verify(token, 'access')).toEqual(platformClaims);
  });

  it('uses the refresh audience for refresh tokens', () => {
    const tokens = harness();

    const token = tokens.issue(
      tenantClaims,
      'refresh',
      new Date(now.getTime() + 1000),
    );

    expect(jwt.decode(token)).toMatchObject({
      iss: AUTH_ISSUER,
      aud: 'orca:refresh',
    });
  });

  it('rejects a pre-cutover token that lacks actorScope and claimVersion', () => {
    const tokens = harness();
    const legacy = signAccess({
      sub: tenantClaims.userId,
      tenantId: tenantClaims.tenantId,
      sid: tenantClaims.sessionId,
      kind: 'access',
      iat: nowSeconds,
      exp: nowSeconds + 900,
    });

    expect(() => tokens.verify(legacy, 'access')).toThrow(
      expect.objectContaining({ code: 'AUTH.UNAUTHENTICATED' }),
    );
  });

  it.each([
    ['smartchain', 'smartchain:access'],
    ['smartchain', 'orca:access'],
    ['orca', 'smartchain:access'],
  ])('rejects a token with issuer %s and audience %s', (issuer, audience) => {
    const tokens = harness();
    const legacy = signAccess(v2Payload(tenantClaims), {
      issuer,
      audience,
    });

    expect(() => tokens.verify(legacy, 'access')).toThrow(
      expect.objectContaining({ code: 'AUTH.UNAUTHENTICATED' }),
    );
  });

  it('rejects a token whose actorScope contradicts its tenantId', () => {
    const tokens = harness();
    const forged = signAccess({
      ...v2Payload(tenantClaims),
      actorScope: 'PLATFORM',
    });
    const forgedUnscoped = signAccess({
      ...v2Payload(platformClaims),
      actorScope: 'TENANT',
    });

    for (const token of [forged, forgedUnscoped])
      expect(() => tokens.verify(token, 'access')).toThrow(
        expect.objectContaining({ code: 'AUTH.UNAUTHENTICATED' }),
      );
  });

  it('rejects a token carrying an older claimVersion', () => {
    const tokens = harness();
    const stale = signAccess({
      ...v2Payload(tenantClaims),
      claimVersion: AUTH_CLAIM_VERSION - 1,
    });

    expect(() => tokens.verify(stale, 'access')).toThrow(
      expect.objectContaining({ code: 'AUTH.UNAUTHENTICATED' }),
    );
  });
});
