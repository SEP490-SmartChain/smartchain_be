import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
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
import {
  PUTAWAY_OVERRIDE_REASONS,
  type PutawayAssignmentInput,
  type PutawayConfirmationInput,
  type PutawayOverrideReason,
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
      'Units actually placed, at most the task quantity; omitted means the whole task. Fewer units close the task and the remainder is planned as a new task.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(2147483646, {
    message: i18nMessage('validation.maximum', { max: 2147483646 }),
  })
  qty?: number;
  @ApiPropertyOptional({
    enum: PUTAWAY_OVERRIDE_REASONS,
    description:
      'Required when the scanned storage bin differs from the suggested destination; records an immutable bin decision.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsIn(PUTAWAY_OVERRIDE_REASONS, { message: i18nMessage('validation.enum') })
  overrideReason?: PutawayOverrideReason;
  @ApiPropertyOptional({
    minLength: 3,
    maxLength: 300,
    description: 'Required for reason OTHER; trimmed note.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(3, { message: i18nMessage('validation.minLength', { min: 3 }) })
  @MaxLength(300, {
    message: i18nMessage('validation.maxLength', { max: 300 }),
  })
  overrideNote?: string;
}
export class PutawayQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  cursor?: string;
}
