import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsInt,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
  IsDateString,
} from 'class-validator';

export class CloseoutOffsetCommandDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') operationKey!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') contractId!: string;
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) expectedVersion!: number;
  @ApiProperty() @Matches(/^[1-9]\d{0,19}$/) amountVnd!: string;
  @ApiProperty() @IsString() @MinLength(5) @MaxLength(1000) reason!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(500) evidenceKey!: string;
}
export class CloseoutRefundCommandDto extends CloseoutOffsetCommandDto {
  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  bankReference!: string;
  @ApiProperty({ format: 'date-time' })
  @IsDateString({ strict: true })
  @Matches(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/,
  )
  transferredAt!: string;
}
export class CloseoutSummaryDto {
  @ApiProperty({ nullable: true, type: String }) contractId!: string | null;
  @ApiProperty({ nullable: true, type: Number }) contractVersion!:
    | number
    | null;
  @ApiProperty() isTerminating!: boolean;
  @ApiProperty() operatingBalanceVnd!: string;
  @ApiProperty() depositBalanceVnd!: string;
  @ApiProperty() debtVnd!: string;
  @ApiProperty() refundableVnd!: string;
  @ApiProperty() blockers!: string[];
}
export class CloseoutMutationDto {
  @ApiProperty() contractId!: string;
  @ApiProperty() status!: string;
  @ApiProperty() operatingBalanceVnd!: string;
  @ApiProperty() depositBalanceVnd!: string;
  @ApiProperty({ type: [String] }) entryIds!: string[];
  @ApiPropertyOptional() transferId?: string;
}
