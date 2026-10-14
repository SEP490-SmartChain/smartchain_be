import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsUUID } from 'class-validator';

export class ReceiptNotificationClaimDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  claimRef!: string;
}
export class ReceiptNotificationOutcomeDto extends ReceiptNotificationClaimDto {
  @ApiProperty({ enum: ['DELIVERED', 'FAILED', 'UNKNOWN'] })
  @IsIn(['DELIVERED', 'FAILED', 'UNKNOWN'])
  status!: 'DELIVERED' | 'FAILED' | 'UNKNOWN';
}
