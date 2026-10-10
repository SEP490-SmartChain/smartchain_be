import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDate,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
  ValidateIf,
} from 'class-validator';

import { i18nMessage } from '@smartchain/shared';

import { CreateAsnLineDto } from './create-asn.dto';

export class UpdateAsnDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 1000 })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(1000, { message: i18nMessage('validation.maximum', { max: 1000 }) })
  cartonCount?: number;
  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  externalReference?: string;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  @IsOptional()
  @Type(() => Date)
  @IsDate({ message: i18nMessage('validation.isoDate') })
  expectedArrivalAt?: Date | null;

  @ApiPropertyOptional({ type: [CreateAsnLineDto], minItems: 1, maxItems: 100 })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayMinSize(1, {
    message: i18nMessage('validation.arrayMinSize', { min: 1 }),
  })
  @ArrayMaxSize(100, {
    message: i18nMessage('validation.arrayMaxSize', { max: 100 }),
  })
  @ValidateNested({ each: true })
  @Type(() => CreateAsnLineDto)
  lines?: CreateAsnLineDto[];

  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(2_147_483_647, {
    message: i18nMessage('validation.maximum', { max: 2147483647 }),
  })
  version!: number;
}
