import { createHash, randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import jwt from 'jsonwebtoken';

import { unauthenticated } from '../domain/auth.errors';
import { ACCESS_TTL_SECONDS, type TokenClaims } from '../domain/auth.types';
import { AuthClock } from './auth-clock';

const ISSUER = 'smartchain';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type TokenKind = 'access' | 'refresh';

@Injectable()
export class AuthTokens {
  constructor(
    private readonly config: ConfigService,
    private readonly clock: AuthClock,
  ) {}

  hash(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  issue(claims: TokenClaims, kind: TokenKind, expiresAt?: Date): string {
    const nowSeconds = Math.floor(this.clock.now().getTime() / 1000);
    return jwt.sign(
      {
        sub: claims.userId,
        tenantId: claims.tenantId,
        sid: claims.sessionId,
        kind,
        nonce: randomUUID(),
        iat: nowSeconds,
        exp: expiresAt
          ? Math.floor(expiresAt.getTime() / 1000)
          : nowSeconds + ACCESS_TTL_SECONDS,
      },
      this.secret(kind),
      { algorithm: 'HS256', issuer: ISSUER, audience: `smartchain:${kind}` },
    );
  }

  verify(token: string, kind: TokenKind): TokenClaims {
    let payload: unknown;
    try {
      payload = jwt.verify(token, this.secret(kind), {
        algorithms: ['HS256'],
        issuer: ISSUER,
        audience: `smartchain:${kind}`,
        clockTimestamp: Math.floor(this.clock.now().getTime() / 1000),
      });
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError) throw unauthenticated();
      throw error;
    }
    if (
      typeof payload !== 'object' ||
      payload === null ||
      !('sub' in payload) ||
      typeof payload.sub !== 'string' ||
      !UUID.test(payload.sub) ||
      !('sid' in payload) ||
      typeof payload.sid !== 'string' ||
      !UUID.test(payload.sid) ||
      !('tenantId' in payload) ||
      !(
        payload.tenantId === null ||
        (typeof payload.tenantId === 'string' && UUID.test(payload.tenantId))
      ) ||
      !('kind' in payload) ||
      payload.kind !== kind ||
      !('exp' in payload) ||
      typeof payload.exp !== 'number'
    )
      throw unauthenticated();
    return {
      userId: payload.sub,
      tenantId: payload.tenantId,
      sessionId: payload.sid,
    };
  }

  private secret(kind: TokenKind): string {
    return this.config.getOrThrow<string>(
      kind === 'access' ? 'JWT_ACCESS_SECRET' : 'JWT_REFRESH_SECRET',
    );
  }
}
