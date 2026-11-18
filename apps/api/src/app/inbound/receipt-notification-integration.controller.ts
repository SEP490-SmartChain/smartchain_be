import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';

import {
  ApiKeyRoute,
  CurrentApiClient,
  receiptNotificationApiKeyContext,
  type ApiKeyPrincipal,
} from '@orca/iam';
import {
  ReceiptNotificationService,
  ReceiptNotificationClaimDto,
  ReceiptNotificationOutcomeDto,
} from '@orca/inventory';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import { API_KEY_SECURITY } from '../common/openapi/swagger';
import {
  ReceiptNotificationClaimResponseDto,
  ReceiptNotificationListDto,
  ReceiptNotificationResponseDto,
} from './receipt-notification.controller';

@ApiTags('receiving notification integration')
@ApiSecurity(API_KEY_SECURITY)
@ApiKeyRoute('notifications:deliver')
@ApiErrorEnvelope(401, 'Missing, revoked or expired integration key')
@ApiErrorEnvelope(
  403,
  'Dedicated notification key and live Owner delegation required',
)
@Controller('v1/integrations/asn-notifications')
export class ReceiptNotificationIntegrationController {
  constructor(private readonly notifications: ReceiptNotificationService) {}

  @Get()
  @ApiOperation({
    summary: 'Read bounded pending notifications for this integration seller',
  })
  @ApiOkEnvelope(ReceiptNotificationListDto)
  pending(
    @CurrentApiClient() client: ApiKeyPrincipal,
  ): ReturnType<ReceiptNotificationService['pending']> {
    return this.notifications.pending(
      receiptNotificationApiKeyContext(client, 'asn_notification.read'),
    );
  }

  @Get(':id')
  @ApiOkEnvelope(ReceiptNotificationResponseDto)
  get(
    @CurrentApiClient() client: ApiKeyPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): ReturnType<ReceiptNotificationService['get']> {
    return this.notifications.get(
      id,
      receiptNotificationApiKeyContext(client, 'asn_notification.read'),
    );
  }

  @Post(':id/claim')
  @HttpCode(200)
  @ApiOkEnvelope(ReceiptNotificationClaimResponseDto)
  claim(
    @CurrentApiClient() client: ApiKeyPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: ReceiptNotificationClaimDto,
  ): ReturnType<ReceiptNotificationService['claim']> {
    return this.notifications.claim(
      id,
      input,
      receiptNotificationApiKeyContext(client, 'asn_notification.update'),
    );
  }

  @Post(':id/outcome')
  @HttpCode(200)
  @ApiOkEnvelope(ReceiptNotificationResponseDto)
  outcome(
    @CurrentApiClient() client: ApiKeyPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: ReceiptNotificationOutcomeDto,
  ): ReturnType<ReceiptNotificationService['outcome']> {
    return this.notifications.outcome(
      id,
      input,
      receiptNotificationApiKeyContext(client, 'asn_notification.update'),
    );
  }
}
