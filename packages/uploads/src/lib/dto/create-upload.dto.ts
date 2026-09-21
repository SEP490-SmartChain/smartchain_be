import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { i18nMessage } from '@smartchain/shared';

import {
  UPLOAD_CONTENT_TYPES,
  UPLOAD_MAX_BYTES,
  UPLOAD_PURPOSES,
  type UploadContentType,
  type UploadPurpose,
} from '../domain/upload.types';

export class CreateUploadDto {
  @ApiProperty({ enum: UPLOAD_PURPOSES, example: 'AVATAR' })
  @IsIn(UPLOAD_PURPOSES, { message: i18nMessage('validation.enum') })
  purpose!: UploadPurpose;

  @ApiProperty({ example: 'avatar.webp', maxLength: 180 })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @IsNotEmpty({ message: i18nMessage('validation.notEmpty') })
  @MaxLength(180, {
    message: i18nMessage('validation.maxLength', { max: 180 }),
  })
  fileName!: string;

  @ApiProperty({ enum: UPLOAD_CONTENT_TYPES, example: 'image/webp' })
  @IsIn(UPLOAD_CONTENT_TYPES, { message: i18nMessage('validation.enum') })
  contentType!: UploadContentType;

  @ApiProperty({
    minimum: 1,
    maximum: UPLOAD_MAX_BYTES,
    description:
      'Declared file size in bytes; the purpose-specific limit is enforced by the service.',
  })
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(UPLOAD_MAX_BYTES, {
    message: i18nMessage('validation.maximum', { max: UPLOAD_MAX_BYTES }),
  })
  fileSizeBytes!: number;
}
