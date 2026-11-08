import { i18nMessage } from '@orca/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class ClaimCreateDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  operationId!: string;
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  fulfillmentItemId!: string;
  @ApiProperty({ minimum: 1, maximum: 2147483647 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(2147483647, {
    message: i18nMessage('validation.maximum', { max: 2147483647 }),
  })
  affectedQty!: number;
  @ApiProperty({ enum: ['LOST', 'DAMAGED'] })
  @IsIn(['LOST', 'DAMAGED'], { message: i18nMessage('validation.enum') })
  incidentType!: 'LOST' | 'DAMAGED';
  @ApiPropertyOptional({
    description:
      'Whole VND; mandatory only without an historical order snapshot.',
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @Matches(/^(0|[1-9]\d{0,19})$/, {
    message: i18nMessage('validation.pattern'),
  })
  declaredCostVnd?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  returnOrderId?: string;
  @ApiProperty({ minLength: 5, maxLength: 2000 })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(5, { message: i18nMessage('validation.minLength', { min: 5 }) })
  @MaxLength(2000, {
    message: i18nMessage('validation.maxLength', { max: 2000 }),
  })
  note!: string;
}
export class ClaimVersionDto {
  @ApiProperty({ minimum: 1 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(2147483647, {
    message: i18nMessage('validation.maximum', { max: 2147483647 }),
  })
  expectedVersion!: number;
}
export class ClaimInvestigationDto extends ClaimVersionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  operationId!: string;
  @ApiProperty({ enum: ['ORCA_WAREHOUSE', 'CARRIER', 'SELLER'] })
  @IsIn(['ORCA_WAREHOUSE', 'CARRIER', 'SELLER'], {
    message: i18nMessage('validation.enum'),
  })
  responsibility!: 'ORCA_WAREHOUSE' | 'CARRIER' | 'SELLER';
  @ApiProperty()
  @IsBoolean({ message: i18nMessage('validation.boolean') })
  complete!: boolean;
  @ApiProperty({ minLength: 5, maxLength: 2000 })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(5, { message: i18nMessage('validation.minLength', { min: 5 }) })
  @MaxLength(2000, {
    message: i18nMessage('validation.maxLength', { max: 2000 }),
  })
  note!: string;
}
export class ClaimDecisionDto extends ClaimVersionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  operationId!: string;
  @ApiProperty({ enum: ['APPROVE', 'REJECT'] })
  @IsIn(['APPROVE', 'REJECT'], { message: i18nMessage('validation.enum') })
  decision!: 'APPROVE' | 'REJECT';
  @ApiProperty({ minLength: 5, maxLength: 2000 })
  @IsString({ message: i18nMessage('validation.string') })
  @MinLength(5, { message: i18nMessage('validation.minLength', { min: 5 }) })
  @MaxLength(2000, {
    message: i18nMessage('validation.maxLength', { max: 2000 }),
  })
  note!: string;
}
export class ClaimEvidenceDto extends ClaimVersionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  evidenceId!: string;
  @ApiProperty({ enum: ['image/jpeg', 'image/png', 'image/webp'] })
  @IsIn(['image/jpeg', 'image/png', 'image/webp'], {
    message: i18nMessage('validation.enum'),
  })
  contentType!: 'image/jpeg' | 'image/png' | 'image/webp';
  @ApiProperty({ minimum: 12, maximum: 5242880 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(12, { message: i18nMessage('validation.minimum', { min: 12 }) })
  @Max(5242880, {
    message: i18nMessage('validation.maximum', { max: 5242880 }),
  })
  fileSizeBytes!: number;
  @ApiProperty({ pattern: '^[0-9a-f]{64}$' })
  @IsString({ message: i18nMessage('validation.string') })
  @Matches(/^[0-9a-f]{64}$/, { message: i18nMessage('validation.pattern') })
  sha256!: string;
}
