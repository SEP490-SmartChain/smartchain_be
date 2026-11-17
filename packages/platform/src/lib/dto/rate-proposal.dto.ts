import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';

export class CreateRateProposalDto {
  @ApiPropertyOptional({
    enum: ['CHEAPEST', 'FASTEST', 'BALANCED'],
    default: 'CHEAPEST',
    description: 'CHEAPEST = eligibility filter, then price, ties by ETA.',
  })
  @IsOptional()
  @IsIn(['CHEAPEST', 'FASTEST', 'BALANCED'])
  objective?: 'CHEAPEST' | 'FASTEST' | 'BALANCED';

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 30,
    description: 'Drop services whose ETA exceeds this many days.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  maxDeliveryDays?: number;
}

export class DecideRateProposalDto {
  @ApiProperty({
    minLength: 3,
    maxLength: 500,
    description: 'Why the proposal is approved or rejected.',
  })
  @IsString()
  @Length(3, 500)
  note!: string;
}

export class RateProposalListQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class PurchaseCardSuggestionQueryDto {
  @ApiProperty() @IsUUID('4') serviceId!: string;
  @ApiProperty({ description: 'Carrier zone code, e.g. NOI_TINH' })
  @Matches(/^[A-Z0-9_-]{1,40}$/)
  zone!: string;
}
