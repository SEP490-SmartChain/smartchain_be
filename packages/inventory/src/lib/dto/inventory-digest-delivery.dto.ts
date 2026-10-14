import { ApiProperty } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  Matches,
} from 'class-validator';

export class InventoryDigestClaimDto {
  @ApiProperty({ maxLength: 128 })
  @IsString()
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9_-]+$/)
  claimRef!: string;
}

export class InventoryDigestOutcomeDto {
  @ApiProperty({ maxLength: 128 })
  @IsString()
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9_-]+$/)
  claimRef!: string;
  @ApiProperty({ enum: ['DELIVERED', 'FAILED', 'UNKNOWN'] })
  @IsIn(['DELIVERED', 'FAILED', 'UNKNOWN'])
  status!: 'DELIVERED' | 'FAILED' | 'UNKNOWN';
  @ApiProperty({ required: false, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  lastError?: string;
}
