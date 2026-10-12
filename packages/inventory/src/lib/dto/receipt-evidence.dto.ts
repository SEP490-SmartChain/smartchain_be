import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsInt, IsUUID, Matches, Max, Min } from 'class-validator';
import { i18nMessage } from '@smartchain/shared';

export class ReceiptEvidenceDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  operationKey!: string;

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

  @ApiProperty({
    minLength: 64,
    maxLength: 64,
    description: 'Lowercase SHA-256 of the actual image bytes.',
  })
  @Matches(/^[0-9a-f]{64}$/, { message: i18nMessage('upload.evidenceInvalid') })
  sha256!: string;
}
