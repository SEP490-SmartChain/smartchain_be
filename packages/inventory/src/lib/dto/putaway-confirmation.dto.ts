import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { i18nMessage } from '@orca/shared';
import type {
  PutawayAssignmentInput,
  PutawayConfirmationInput,
} from '../domain/putaway-confirmation';
class PutawayCommandDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  operationKey!: string;
  @ApiProperty({ minimum: 1, maximum: 2147483646 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(2147483646, {
    message: i18nMessage('validation.maximum', { max: 2147483646 }),
  })
  expectedVersion!: number;
}
export class PutawayAssignmentDto
  extends PutawayCommandDto
  implements PutawayAssignmentInput
{
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  assigneeId!: string;
}
export class PutawayLabelVerificationDto {
  @ApiProperty({ minimum: 1, maximum: 2147483646 })
  @IsInt()
  @Min(1)
  @Max(2147483646)
  expectedVersion!: number;

  @ApiProperty({ minLength: 1, maxLength: 128 })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  binBarcode!: string;
}

export class PutawayConfirmationDto
  extends PutawayCommandDto
  implements PutawayConfirmationInput
{
  @ApiPropertyOptional({
    maxLength: 128,
    minLength: 1,
    description: 'Part of the full scan confirmation.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(1, { message: i18nMessage('validation.minLength', { min: 1 }) })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  fromBinScan?: string;
  @ApiProperty({
    maxLength: 128,
    minLength: 1,
    description:
      'Code or barcode of the storage bin where the goods were placed.',
  })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(1, { message: i18nMessage('validation.minLength', { min: 1 }) })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  toBinScan!: string;
  @ApiPropertyOptional({
    maxLength: 128,
    minLength: 1,
    description: 'Part of the full scan confirmation.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(1, { message: i18nMessage('validation.minLength', { min: 1 }) })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  skuScan?: string;
  @ApiPropertyOptional({
    maxLength: 128,
    minLength: 1,
    description: 'Part of the full scan confirmation.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(1, { message: i18nMessage('validation.minLength', { min: 1 }) })
  @MaxLength(128, {
    message: i18nMessage('validation.maxLength', { max: 128 }),
  })
  lotScan?: string;
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 2147483646,
    description:
      'Quantity physically stored in this scan. Omit to confirm the remaining quantity.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(2147483646, {
    message: i18nMessage('validation.maximum', { max: 2147483646 }),
  })
  qty?: number;

  @ApiPropertyOptional({
    minLength: 3,
    maxLength: 500,
    description: 'Required when scanning a different storage bin.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(3, { message: i18nMessage('validation.minLength', { min: 3 }) })
  @MaxLength(500, {
    message: i18nMessage('validation.maxLength', { max: 500 }),
  })
  reason?: string;
}
export class PutawayQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  cursor?: string;
}
