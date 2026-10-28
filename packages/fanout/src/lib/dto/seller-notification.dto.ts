import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsUUID } from 'class-validator';

import { i18nMessage, SELLER_NOTIFICATION_TOPICS } from '@orca/shared';

export class SellerNotificationFamilyDto {
  @ApiProperty({ enum: ['BILLING', 'ORDERS'] })
  @IsIn(['BILLING', 'ORDERS'], { message: i18nMessage('validation.failed') })
  family!: 'BILLING' | 'ORDERS';
}
export class SellerNotificationClaimDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  claimRef!: string;
}
export class SellerNotificationOutcomeDto extends SellerNotificationClaimDto {
  @ApiProperty({ enum: ['DELIVERED', 'FAILED', 'UNKNOWN'] })
  @IsIn(['DELIVERED', 'FAILED', 'UNKNOWN'], {
    message: i18nMessage('validation.failed'),
  })
  status!: 'DELIVERED' | 'FAILED' | 'UNKNOWN';
}
export class SellerNotificationPayloadDto {
  @ApiProperty({ enum: SELLER_NOTIFICATION_TOPICS }) topic!: string;
  @ApiProperty({ format: 'uuid' }) resourceId!: string;
  @ApiProperty({
    maxLength: 100,
    description:
      'Immutable business episode reference, not a transport retry ID.',
  })
  sourceVersion!: string;
  @ApiProperty({ format: 'date-time' }) occurredAt!: string;
  @ApiProperty({ format: 'date-time' }) notBefore!: string;
  @ApiProperty({ format: 'date-time', nullable: true }) expiresAt!:
    | string
    | null;
}
export class SellerNotificationViewDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: ['BILLING', 'ORDERS'] }) family!: string;
  @ApiProperty({
    enum: [
      'PENDING',
      'CLAIMED',
      'DELIVERED',
      'FAILED',
      'UNKNOWN',
      'SUPPRESSED',
    ],
  })
  status!: string;
  @ApiProperty({
    type: SellerNotificationPayloadDto,
    description:
      'Closed versioned topic/resource/episode and timing projection. No customer PII or financial amounts.',
  })
  payload!: SellerNotificationPayloadDto;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({
    description:
      'Authenticated portal link; never a bearer token or a business command.',
  })
  link!: string;
  @ApiProperty({
    nullable: true,
    description:
      'Allowlisted relative PDF API path. Fetch with this same Owner credential.',
  })
  pdfPath!: string | null;
}
export class SellerNotificationClaimViewDto extends SellerNotificationViewDto {
  @ApiProperty({
    description:
      'Send only when true. Claim replay never authorizes another send.',
  })
  shouldSend!: boolean;
  @ApiProperty({ nullable: true, format: 'uuid' }) claimRef!: string | null;
  @ApiProperty({
    nullable: true,
    description:
      'Current authenticated Owner email, returned only on the first successful claim.',
  })
  recipient!: string | null;
}
export class SellerNotificationPageDto {
  @ApiProperty({ type: [SellerNotificationViewDto] })
  items!: SellerNotificationViewDto[];
}
export class SellerNotificationRefreshDto {
  @ApiProperty() captured!: number;
  @ApiProperty({
    description:
      'Another bounded refresh may have work. Never a reason to resend claimed notices.',
  })
  hasMore!: boolean;
}
