import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
  SellerNotificationService,
  SellerNotificationClaimDto,
  SellerNotificationOutcomeDto,
  SellerNotificationFamilyDto,
  SellerNotificationViewDto,
  SellerNotificationClaimViewDto,
  SellerNotificationPageDto,
  SellerNotificationRefreshDto,
} from '@orca/fanout';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@Controller('v1/seller-notifications')
@ApiTags('seller-edge-notifications')
@ApiBearerAuth()
@RequireRoles('SELLER_OWNER')
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(
  403,
  'Active Seller Owner required; staff and platform identities cannot deliver seller finance',
)
@ApiErrorEnvelope(409, 'Conflicting delivery claim or outcome')
export class SellerNotificationsController {
  constructor(private readonly notices: SellerNotificationService) {}
  @Post('refresh')
  @HttpCode(200)
  @RequireOrcaAction('seller_notification.create')
  @ApiOperation({
    summary:
      'Capture at most 100 currently eligible own-seller notification intents; never changes business records',
  })
  @ApiOkEnvelope(SellerNotificationRefreshDto)
  refresh(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: SellerNotificationFamilyDto,
  ) {
    return this.notices.refresh(
      orcaDatabaseContext(actor, 'seller_notification.create'),
      input.family,
    );
  }
  @Get()
  @RequireOrcaAction('seller_notification.read')
  @ApiOperation({
    summary:
      'Recover up to 100 pending own-seller notices, including after an edge outage',
  })
  @ApiOkEnvelope(SellerNotificationPageDto)
  pending(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: SellerNotificationFamilyDto,
  ) {
    return this.notices.pending(
      orcaDatabaseContext(actor, 'seller_notification.read'),
      query.family,
    );
  }
  @Get(':id')
  @RequireOrcaAction('seller_notification.read')
  @ApiOkEnvelope(SellerNotificationViewDto)
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.notices.get(
      id,
      orcaDatabaseContext(actor, 'seller_notification.read'),
    );
  }
  @Post(':id/claim')
  @HttpCode(200)
  @RequireOrcaAction('seller_notification.update')
  @ApiOperation({
    summary:
      'Recheck current business state, suppress stale reminders, and claim delivery once',
  })
  @ApiOkEnvelope(SellerNotificationClaimViewDto)
  claim(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: SellerNotificationClaimDto,
  ) {
    return this.notices.claim(
      id,
      input.claimRef,
      orcaDatabaseContext(actor, 'seller_notification.update'),
    );
  }
  @Post(':id/outcome')
  @HttpCode(200)
  @RequireOrcaAction('seller_notification.update')
  @ApiOperation({
    summary:
      'Record provider acknowledgement or UNKNOWN independently; never reset a claim or post money',
  })
  @ApiOkEnvelope(SellerNotificationViewDto)
  outcome(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: SellerNotificationOutcomeDto,
  ) {
    return this.notices.outcome(
      id,
      input.claimRef,
      input.status,
      orcaDatabaseContext(actor, 'seller_notification.update'),
    );
  }
}
