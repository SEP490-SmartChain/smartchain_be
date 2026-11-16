import { Controller, Get } from '@nestjs/common';

import { PublicRoute } from '../../../guards/auth.guard';
import type { GooglePublicConfigDto } from '../../shared';
import { GoogleTokenAuthService } from './google-token-auth.service';

/**
 * `GET /api/v1/auth/google/config` — static route registered before any
 * dynamic `/v1/auth/:param` route. The frontend uses it to decide whether the
 * Google sign-in button is rendered at all.
 */
@Controller('v1/auth/google')
export class GoogleTokenAuthController {
  constructor(private readonly service: GoogleTokenAuthService) {}

  @PublicRoute()
  @Get('config')
  getConfig(): GooglePublicConfigDto {
    return this.service.getPublicConfig();
  }
}
