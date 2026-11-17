import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';

import type { AuthProfile } from '../../../domain/auth.types';
import { PublicRoute } from '../../../guards/auth.guard';
import type { GoogleLoginDto, GoogleOnboardingProfileDto } from '../../shared';
import {
  verifyGoogleAuthOrigin,
  type GoogleAuthRequestPort,
} from './google-auth-origin';
import { GoogleSessionLoginService } from './google-session-login.service';

/** Structural subset of the Express response used by the auth cookie flow. */
export interface GoogleAuthResponsePort {
  cookie(
    name: string,
    value: string,
    options: GoogleRefreshCookieOptions,
  ): void;
  setHeader(name: string, value: string): void;
}

export interface GoogleRefreshCookieOptions {
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly sameSite: 'strict';
  readonly path: string;
  readonly expires?: Date;
}

export const GOOGLE_REFRESH_COOKIE_NAME = 'orca_refresh';
export const GOOGLE_REFRESH_COOKIE_PATH = '/api/v1/auth';

export function buildGoogleRefreshCookieOptions(
  rememberSession: boolean,
  expiresAt: Date,
): GoogleRefreshCookieOptions {
  const nodeEnv = process.env['NODE_ENV'] ?? 'production';
  return {
    httpOnly: true,
    secure: !['development', 'test'].includes(nodeEnv),
    sameSite: 'strict',
    path: GOOGLE_REFRESH_COOKIE_PATH,
    ...(rememberSession ? { expires: expiresAt } : {}),
  };
}

export type GoogleLoginClientResponse =
  | {
      readonly status: 'AUTHENTICATED';
      readonly accessToken: string;
      readonly expiresIn: number;
      readonly user: AuthProfile;
    }
  | {
      readonly status: 'ONBOARDING_REQUIRED';
      readonly onboardingToken: string;
      readonly expiresIn: number;
      readonly googleProfile: GoogleOnboardingProfileDto;
    };

/**
 * `POST /api/v1/auth/google/login` — static route, registered before any
 * `/v1/auth/:param` route. Never leaks the refresh token in the body; it is
 * delivered as the HttpOnly `orca_refresh` cookie shared with password login.
 */
@Controller('v1/auth/google')
export class GoogleSessionLoginController {
  constructor(private readonly service: GoogleSessionLoginService) {}

  @PublicRoute()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() input: GoogleLoginDto,
    @Res({ passthrough: true }) response: GoogleAuthResponsePort,
    @Req() request?: GoogleAuthRequestPort,
  ): Promise<GoogleLoginClientResponse> {
    verifyGoogleAuthOrigin(request);
    const outcome = await this.service.loginWithGoogle(input);
    response.setHeader('Cache-Control', 'no-store');

    if (outcome.status === 'ONBOARDING_REQUIRED') {
      return outcome;
    }

    response.cookie(
      GOOGLE_REFRESH_COOKIE_NAME,
      outcome.refreshToken,
      buildGoogleRefreshCookieOptions(
        outcome.rememberSession,
        outcome.refreshExpiresAt,
      ),
    );
    return {
      status: 'AUTHENTICATED',
      accessToken: outcome.accessToken,
      expiresIn: outcome.expiresIn,
      user: outcome.user,
    };
  }
}
