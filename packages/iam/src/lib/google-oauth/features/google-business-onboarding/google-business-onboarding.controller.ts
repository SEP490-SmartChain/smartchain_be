import { Body, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';

import type { AuthProfile } from '../../../domain/auth.types';
import { PublicRoute } from '../../../guards/auth.guard';
import type { RegisterGoogleBusinessDto } from '../../shared';
import {
  GOOGLE_REFRESH_COOKIE_NAME,
  buildGoogleRefreshCookieOptions,
  type GoogleAuthResponsePort,
} from './google-auth-response';
import {
  verifyGoogleAuthOrigin,
  type GoogleAuthRequestPort,
} from './google-auth-origin';
import { GoogleBusinessOnboardingService } from './google-business-onboarding.service';

export type RegisterGoogleBusinessClientResponse = {
  readonly status: 'AUTHENTICATED';
  readonly tenantId: string;
  readonly tenantSlug: string;
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly user: AuthProfile;
};

/**
 * `POST /api/v1/auth/google/register` — static route, registered before any
 * dynamic `/v1/auth/:param` route. Completes the Google onboarding session,
 * creates the seller workspace and logs the owner in immediately.
 */
@Controller('v1/auth/google')
export class GoogleBusinessOnboardingController {
  constructor(private readonly service: GoogleBusinessOnboardingService) {}

  @PublicRoute()
  @Post('register')
  @HttpCode(200)
  async register(
    @Body() input: RegisterGoogleBusinessDto,
    @Res({ passthrough: true }) response: GoogleAuthResponsePort,
    @Req() request?: GoogleAuthRequestPort,
  ): Promise<RegisterGoogleBusinessClientResponse> {
    verifyGoogleAuthOrigin(request);
    const outcome = await this.service.registerGoogleBusiness(input);
    response.setHeader('Cache-Control', 'no-store');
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
      tenantId: outcome.tenantId,
      tenantSlug: outcome.tenantSlug,
      accessToken: outcome.accessToken,
      expiresIn: outcome.expiresIn,
      user: outcome.user,
    };
  }
}
