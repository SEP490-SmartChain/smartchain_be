import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { ApplicationError } from '@orca/shared';

import { AuthClock } from '../adapters/auth-clock';
import { AuthTokens } from '../adapters/auth-tokens';
import { PasswordHasher } from '../adapters/password-hasher';
import { accountSuspended, invalidCredentials } from '../domain/auth.errors';
import {
  ACCESS_TTL_SECONDS,
  REFRESH_TTL_SECONDS,
  type AuthPrincipal,
  type SessionResult,
} from '../domain/auth.types';
import type { LoginDto } from '../dto/login.dto';
import { AuthRepository } from '../repositories/auth.repository';
import { TokenBlacklist } from '../ports/token-blacklist.port';

@Injectable()
export class IamService {
  constructor(
    private readonly repository: AuthRepository,
    private readonly passwords: PasswordHasher,
    private readonly tokens: AuthTokens,
    private readonly clock: AuthClock,
    private readonly blacklist: TokenBlacklist,
  ) {}

  async login(input: LoginDto): Promise<SessionResult> {
    const accounts = await this.repository.findAccounts(
      input.email,
      input.workspaceSlug,
    );
    const matches = [];
    if (accounts.length === 0)
      await this.passwords.verify(undefined, input.password);
    for (const account of accounts)
      if (await this.passwords.verify(account.passwordHash, input.password))
        matches.push(account);
    if (matches.length > 1)
      throw new ApplicationError({
        category: 'CONFLICT',
        code: 'AUTH.WORKSPACE_REQUIRED',
        message: 'Enter your workspace slug to select an account.',
        messageKey: 'auth.workspaceRequired',
      });
    const owner = matches[0];
    if (!owner) throw invalidCredentials();
    if (
      owner.tenantId &&
      (await this.blacklist.isTenantBlacklisted(owner.tenantId))
    ) {
      throw accountSuspended();
    }
    const now = this.clock.now();
    const sessionTtl = input.shortSession
      ? ACCESS_TTL_SECONDS
      : REFRESH_TTL_SECONDS;
    const expiresAt = new Date(now.getTime() + sessionTtl * 1000);
    const sessionId = randomUUID();
    const refreshToken = this.tokens.issue(
      { ...owner, sessionId },
      'refresh',
      expiresAt,
    );
    const user = await this.repository.createSession(
      owner,
      {
        id: sessionId,
        expiresAt,
        tokenHash: this.tokens.hash(refreshToken),
        rememberSession: input.rememberSession,
      },
      now,
    );
    return {
      user,
      refreshToken,
      expiresAt,
      rememberSession: input.rememberSession,
      accessToken: this.tokens.issue({ ...owner, sessionId }, 'access'),
      expiresIn: ACCESS_TTL_SECONDS,
    };
  }

  async refresh(refreshToken: string): Promise<SessionResult> {
    const claims = this.tokens.verify(refreshToken, 'refresh');
    if (
      claims.tenantId &&
      (await this.blacklist.isTenantBlacklisted(claims.tenantId))
    ) {
      throw accountSuspended();
    }
    const now = this.clock.now();
    const current = await this.repository.findSession(
      claims,
      claims.sessionId,
      now,
    );
    const nextToken = this.tokens.issue(
      claims,
      'refresh',
      current.session.expiresAt,
    );
    const { user, session } = await this.repository.rotateSession(
      claims,
      claims.sessionId,
      this.tokens.hash(refreshToken),
      this.tokens.hash(nextToken),
      now,
    );
    return {
      user,
      refreshToken: nextToken,
      expiresAt: session.expiresAt,
      rememberSession: session.rememberSession,
      accessToken: this.tokens.issue(claims, 'access'),
      expiresIn: ACCESS_TTL_SECONDS,
    };
  }

  async authenticate(accessToken: string): Promise<AuthPrincipal> {
    if (await this.blacklist.has(accessToken)) {
      throw invalidCredentials();
    }
    const claims = this.tokens.verify(accessToken, 'access');
    if (
      claims.tenantId &&
      (await this.blacklist.isTenantBlacklisted(claims.tenantId))
    ) {
      throw accountSuspended();
    }
    const { user } = await this.repository.findSession(
      claims,
      claims.sessionId,
      this.clock.now(),
    );
    // `actorScope` comes from the freshly-read owner row inside the repository,
    // not from the JWT claim, so a revoked/edited owner row is authoritative.
    return { ...user, sessionId: claims.sessionId };
  }

  async logout(refreshToken: string, accessToken?: string): Promise<void> {
    const claims = this.tokens.verify(refreshToken, 'refresh');
    await this.repository.revokeSession(
      claims,
      claims.sessionId,
      this.clock.now(),
    );
    if (accessToken) {
      try {
        this.tokens.verify(accessToken, 'access');
        await this.blacklist.add(accessToken, ACCESS_TTL_SECONDS);
      } catch {
        // Ignored if access token is already expired or invalid
      }
    }
  }
}
