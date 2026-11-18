import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Header,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import type { OrcaPlatformRlsContext } from '@orca/db';
import {
  buildOrcaContext,
  CurrentUser,
  RequireRoles,
  type AuthPrincipal,
} from '@orca/iam';
import {
  CarrierWebhookSettingsService,
  CarrierWebhookSettingsResponseDto,
  UpdateCarrierWebhookSettingsDto,
} from '@orca/tracking';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('Platform - Carrier Webhooks')
@ApiBearerAuth()
@RequireRoles('ORCA_ADMIN')
@ApiErrorEnvelope(400, 'Invalid webhook configuration')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Current platform Admin grant required')
@ApiErrorEnvelope(409, 'Stale configuration; reload before saving')
@Controller('v1/platform/carrier-webhooks')
export class PlatformCarrierWebhooksController {
  constructor(private readonly service: CarrierWebhookSettingsService) {}

  private context(actor: AuthPrincipal): OrcaPlatformRlsContext {
    const context = buildOrcaContext(actor, 'carrier.update');
    if (context.actorScope !== 'PLATFORM') throw new ForbiddenException();
    return context;
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Read inbound carrier webhook configuration without secrets or token hashes',
  })
  @ApiOkEnvelope(CarrierWebhookSettingsResponseDto, { isArray: true })
  list(
    @CurrentUser() actor: AuthPrincipal,
  ): Promise<CarrierWebhookSettingsResponseDto[]> {
    return this.service.list(this.context(actor));
  }

  @Patch(':carrierCode')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Configure inbound GHN/GHTK/Viettel Post callbacks for this deployment; provider registration remains manual',
  })
  @ApiOkEnvelope(CarrierWebhookSettingsResponseDto)
  update(
    @CurrentUser() actor: AuthPrincipal,
    @Param('carrierCode') carrierCode: string,
    @Body() input: UpdateCarrierWebhookSettingsDto,
  ): Promise<CarrierWebhookSettingsResponseDto> {
    return this.service.update(this.context(actor), carrierCode, input);
  }
}
