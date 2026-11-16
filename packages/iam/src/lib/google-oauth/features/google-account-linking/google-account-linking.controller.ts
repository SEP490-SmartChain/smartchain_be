import { Body, Controller, HttpCode, Post } from '@nestjs/common';

import { AuthenticatedOnly, CurrentUser } from '../../../guards/auth.guard';
import type {
  GoogleLinkDto,
  GoogleLinkResponseDto,
  TenantActorPrincipal,
} from '../../shared';
import { GoogleAccountLinkingService } from './google-account-linking.service';

/**
 * `POST /api/v1/auth/google/link` — authenticated tenant route. Static path,
 * registered before any dynamic `/v1/auth/:param` route. `@CurrentUser()`
 * injects the full `AuthPrincipal`; the service only consumes the tenant
 * principal fields and enforces `actorScope === 'TENANT'` itself.
 */
@Controller('v1/auth/google')
export class GoogleAccountLinkingController {
  constructor(private readonly service: GoogleAccountLinkingService) {}

  @AuthenticatedOnly()
  @Post('link')
  @HttpCode(200)
  link(
    @CurrentUser() actor: TenantActorPrincipal,
    @Body() input: GoogleLinkDto,
  ): Promise<GoogleLinkResponseDto> {
    return this.service.linkAccount(actor, input);
  }
}
