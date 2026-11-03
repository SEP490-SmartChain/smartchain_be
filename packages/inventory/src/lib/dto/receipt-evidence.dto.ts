import { ApiProperty, PickType } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsUUID,
  Matches,
  Max,
  Min,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { i18nMessage } from '@orca/shared';

export class ReceiptMediaDto {
  @ApiProperty({
    minimum: 1,
    description: 'Current receiving round from the receipt workspace',
  })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  expectedRound!: number;
  @ApiProperty({
    required: false,
    maxLength: 1000,
    description: 'Observed receipt exception or packaging note',
  })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(1000, {
    message: i18nMessage('validation.maxLength', { max: 1000 }),
  })
  note?: string;
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  operationKey!: string;

  @ApiProperty({
    enum: ['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/webm'],
  })
  @IsIn(['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'video/webm'], {
    message: i18nMessage('upload.evidenceInvalid'),
  })
  contentType!:
    | 'image/png'
    | 'image/jpeg'
    | 'image/webp'
    | 'video/mp4'
    | 'video/webm';

  @ApiProperty({ minimum: 12, maximum: 52428800 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(12, { message: i18nMessage('validation.minimum', { min: 12 }) })
  @Max(52428800, {
    message: i18nMessage('validation.maximum', { max: 52428800 }),
  })
  fileSizeBytes!: number;

  @ApiProperty({
    minLength: 64,
    maxLength: 64,
    description: 'Lowercase SHA-256 of the actual image bytes.',
  })
  @Matches(/^[0-9a-f]{64}$/, { message: i18nMessage('upload.evidenceInvalid') })
  sha256!: string;
}

/** Keep existing lot-photo clients on their original image-only contract. */
export class ReceiptEvidenceDto extends PickType(ReceiptMediaDto, [
  'operationKey',
  'sha256',
] as const) {
  @ApiProperty({ enum: ['image/png', 'image/jpeg', 'image/webp'] })
  @IsIn(['image/png', 'image/jpeg', 'image/webp'], {
    message: i18nMessage('upload.evidenceInvalid'),
  })
  contentType!: 'image/png' | 'image/jpeg' | 'image/webp';

  @ApiProperty({ minimum: 12, maximum: 5242880 })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(12, { message: i18nMessage('validation.minimum', { min: 12 }) })
  @Max(5242880, {
    message: i18nMessage('validation.maximum', { max: 5242880 }),
  })
  fileSizeBytes!: number;
}
