import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
  ValidateIf,
} from 'class-validator';
import { i18nMessage } from '@orca/shared';
import { IngestOrderDto } from './ingest-order.dto';

export class FriendlyChannelItemDto {
  @ApiProperty()
  @IsString({ message: i18nMessage('validation.string') })
  @Length(1, 100, {
    message: i18nMessage('validation.lengthBetween', { min: 1, max: 100 }),
  })
  sku!: string;
  @ApiProperty()
  @IsInt({ message: i18nMessage('validation.integer') })
  @Min(1, { message: i18nMessage('validation.minimum', { min: 1 }) })
  @Max(1000000, {
    message: i18nMessage('validation.maximum', { max: 1000000 }),
  })
  qty!: number;
  @ApiPropertyOptional({
    description:
      'Required for legacy detailed entry; omit with collectionAmount.',
  })
  @ValidateIf((_object, value: unknown) => value !== undefined)
  @Matches(/^(0|[1-9]\d{0,11})$/, {
    message: i18nMessage('validation.pattern'),
  })
  unitPrice!: string;
}
export class FriendlyChannelOrderDto extends OmitType(IngestOrderDto, [
  'items',
  'toProvinceCode',
  'toWardCode',
  'externalOrderCode',
] as const) {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @Length(1, 100, {
    message: i18nMessage('validation.lengthBetween', { min: 1, max: 100 }),
  })
  externalOrderCode?: string;
  @ApiProperty()
  @IsString({ message: i18nMessage('validation.string') })
  @Length(1, 150, {
    message: i18nMessage('validation.lengthBetween', { min: 1, max: 150 }),
  })
  provinceName!: string;
  @ApiProperty()
  @IsString({ message: i18nMessage('validation.string') })
  @Length(1, 150, {
    message: i18nMessage('validation.lengthBetween', { min: 1, max: 150 }),
  })
  wardName!: string;
  @ApiProperty({ type: [FriendlyChannelItemDto] })
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayMinSize(1, {
    message: i18nMessage('validation.arrayMinSize', { min: 1 }),
  })
  @ArrayMaxSize(100, {
    message: i18nMessage('validation.arrayMaxSize', { max: 100 }),
  })
  @ValidateNested({ each: true })
  @Type(() => FriendlyChannelItemDto)
  items!: FriendlyChannelItemDto[];
}
