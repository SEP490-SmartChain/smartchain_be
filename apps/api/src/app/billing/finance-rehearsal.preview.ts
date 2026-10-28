/** Test-only loopback preview; never imported by an application module. */
import { Body, Controller, Get, Inject, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';

import {
  AuthenticatedOnly,
  CurrentUser,
  PublicRoute,
  type AuthPrincipal,
} from '@orca/iam';
import { ApplicationError } from '@orca/shared';

export const REHEARSAL_SESSIONS = 'SS1041_SYNTHETIC_SESSIONS';
export interface RehearsalSessions {
  readonly accounts: ReadonlyMap<string, AuthPrincipal>;
  readonly tokens: Map<string, AuthPrincipal>;
  tokenFor(actor: AuthPrincipal): string;
}
function unauthorized(): never {
  throw new ApplicationError({
    category: 'AUTHENTICATION',
    code: 'AUTH.UNAUTHENTICATED',
    message: 'Synthetic rehearsal session required',
    messageKey: 'common.unauthenticated',
    retryable: false,
  });
}
function profile(actor: AuthPrincipal) {
  return {
    ...actor,
    serviceStatus: actor.actorScope === 'TENANT' ? 'ACTIVE' : null,
  };
}
@Controller('v1/auth')
export class FinanceRehearsalAuthController {
  constructor(
    @Inject(REHEARSAL_SESSIONS) private readonly sessions: RehearsalSessions,
  ) {
    if (
      process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
      process.env['SS1041_PREVIEW'] !== '1'
    )
      throw new Error(
        'SS1041 synthetic login is restricted to the disposable preview',
      );
  }
  @Post('login')
  @PublicRoute()
  login(
    @Body() input: Record<string, unknown>,
    @Res({ passthrough: true }) response: Response,
  ) {
    const actor =
      typeof input['email'] === 'string'
        ? this.sessions.accounts.get(input['email'])
        : undefined;
    if (!actor || input['password'] !== 'SS1041-preview-only') unauthorized();
    const accessToken = this.sessions.tokenFor(actor);
    response.cookie('ss1041_preview_session', accessToken, {
      httpOnly: true,
      sameSite: 'strict',
      path: '/api/v1/auth',
      maxAge: 3600000,
    });
    return { accessToken, expiresIn: 3600, user: profile(actor) };
  }
  @Get('me')
  @AuthenticatedOnly()
  me(@CurrentUser() actor: AuthPrincipal) {
    return profile(actor);
  }
  @Post('refresh')
  @PublicRoute()
  refresh(@Req() request: Request) {
    const token = /(?:^|;\s*)ss1041_preview_session=([^;]+)/.exec(
      request.headers.cookie ?? '',
    )?.[1];
    const actor = token ? this.sessions.tokens.get(token) : undefined;
    if (!actor || !token) unauthorized();
    return { accessToken: token, expiresIn: 3600, user: profile(actor) };
  }
  @Post('logout')
  @PublicRoute()
  logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const token = /(?:^|;\s*)ss1041_preview_session=([^;]+)/.exec(
      request.headers.cookie ?? '',
    )?.[1];
    if (token) this.sessions.tokens.delete(token);
    response.clearCookie('ss1041_preview_session', { path: '/api/v1/auth' });
    return null;
  }
}
