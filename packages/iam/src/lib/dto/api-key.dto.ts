import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CursorPaginationQueryDto, i18nMessage } from '@smartchain/shared';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';

import {
  API_KEY_EXPIRY_DAYS,
  API_KEY_SCOPES,
  type ApiKeyExpiryDays,
  type ApiKeyScope,
} from '../domain/api-key.types';

const API_KEY_NAME_MIN_LENGTH = 3;
const API_KEY_NAME_MAX_LENGTH = 100;
const API_KEY_LIST_MAX_LIMIT = 50;

export class CreateApiKeyDto {
  @ApiProperty({
    description:
      'Label that tells the integration apart, e.g. "Odoo Production"',
    minLength: API_KEY_NAME_MIN_LENGTH,
    maxLength: API_KEY_NAME_MAX_LENGTH,
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: i18nMessage('validation.string') })
  @Length(API_KEY_NAME_MIN_LENGTH, API_KEY_NAME_MAX_LENGTH, {
    message: i18nMessage('validation.lengthBetween', {
      min: API_KEY_NAME_MIN_LENGTH,
      max: API_KEY_NAME_MAX_LENGTH,
    }),
  })
  name!: string;

  @ApiProperty({ enum: API_KEY_SCOPES, isArray: true, minItems: 1 })
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayMinSize(1, {
    message: i18nMessage('validation.arrayMinSize', { min: 1 }),
  })
  @ArrayUnique({ message: i18nMessage('validation.arrayUnique') })
  @IsIn(API_KEY_SCOPES, {
    each: true,
    message: i18nMessage('validation.enum'),
  })
  scopes!: ApiKeyScope[];

  @ApiPropertyOptional({
    enum: API_KEY_EXPIRY_DAYS,
    type: Number,
    description:
      'Days until the key expires; omit for a key that never expires',
  })
  @IsOptional()
  @IsIn(API_KEY_EXPIRY_DAYS, { message: i18nMessage('validation.enum') })
  expiresInDays?: ApiKeyExpiryDays;
}

export class ApiKeyListQueryDto extends CursorPaginationQueryDto {
  @ApiPropertyOptional({
    description: `Number of keys to return (1-${API_KEY_LIST_MAX_LIMIT})`,
    default: 20,
    minimum: 1,
    maximum: API_KEY_LIST_MAX_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(API_KEY_LIST_MAX_LIMIT, {
    message: i18nMessage('validation.maximum', { max: API_KEY_LIST_MAX_LIMIT }),
  })
  override limit = 20;

  @ApiPropertyOptional({
    description: 'API key UUID cursor for keyset pagination',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  override cursor?: string = undefined;
}
