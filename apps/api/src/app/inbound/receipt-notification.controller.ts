import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentUser,
  RequireOrcaAction,
  orcaDatabaseContext,
  type AuthPrincipal,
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

export class ReceiptNotificationResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({
    enum: ['PENDING', 'CLAIMED', 'DELIVERED', 'FAILED', 'UNKNOWN'],
  })
  status!: string;
  @ApiProperty({
    type: Object,
    description:
      'Closed ASN/receipt/QC summary; no private photos, staff identities or prices.',
  })
  payload!: Record<string, unknown>;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
}
export class ReceiptNotificationClaimResponseDto extends ReceiptNotificationResponseDto {
  @ApiProperty({
    description:
      'True only for the first claim response. Never send on replay.',
  })
  shouldSend!: boolean;
  @ApiProperty({ nullable: true, format: 'uuid' }) claimRef!: string | null;
  @ApiProperty({
    nullable: true,
    description:
      'Current active Owner email resolved by BE; never supplied by the webhook or caller.',
  })
  recipient!: string | null;
}
export class ReceiptNotificationListDto {
  @ApiProperty({ type: [ReceiptNotificationResponseDto] })
  items!: ReceiptNotificationResponseDto[];
}
@ApiTags('receiving notifications')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Active Seller Owner scope is required')
@Controller('v1/asn-notifications')
export class ReceiptNotificationController {
  constructor(private readonly notifications: ReceiptNotificationService) {}
  @Get()
  @RequireOrcaAction('asn_notification.read')
  @ApiOperation({
    summary: 'Read up to 100 pending receipt notifications for edge recovery',
  })
  @ApiOkEnvelope(ReceiptNotificationListDto)
  pending(@CurrentUser() actor: AuthPrincipal) {
    return this.notifications.pending(
      orcaDatabaseContext(actor, 'asn_notification.read'),
    );
  }
  @Get(':id')
  @RequireOrcaAction('asn_notification.read')
  @ApiOperation({
    summary: 'Read one seller receipt notification by signed event ID',
  })
  @ApiOkEnvelope(ReceiptNotificationResponseDto)
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.notifications.get(
      id,
      orcaDatabaseContext(actor, 'asn_notification.read'),
    );
  }
  @Post(':id/claim')
  @HttpCode(200)
  @RequireOrcaAction('asn_notification.update')
  @ApiOperation({
    summary:
      'Claim the receipt email once; uncertain claims never authorize another send',
  })
  @ApiOkEnvelope(ReceiptNotificationClaimResponseDto)
  claim(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: ReceiptNotificationClaimDto,
  ) {
    return this.notifications.claim(
      id,
      input,
      orcaDatabaseContext(actor, 'asn_notification.update'),
    );
  }
  @Post(':id/outcome')
  @HttpCode(200)
  @RequireOrcaAction('asn_notification.update')
  @ApiOperation({
    summary:
      'Persist SMTP acknowledgement or an uncertain/failed delivery independently of receiving',
  })
  @ApiOkEnvelope(ReceiptNotificationResponseDto)
  outcome(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: ReceiptNotificationOutcomeDto,
  ) {
    return this.notifications.outcome(
      id,
      input,
      orcaDatabaseContext(actor, 'asn_notification.update'),
    );
  }
}
