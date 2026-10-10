import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { CursorPaginationQueryDto, i18nMessage } from '@smartchain/shared';

export class PlatformStaffQueryDto extends CursorPaginationQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4', { message: i18nMessage('validation.uuid') })
  override cursor: string | undefined = undefined;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString({ message: i18nMessage('validation.string') })
  @MaxLength(100, {
    message: i18nMessage('validation.maxLength', { max: 100 }),
  })
  search?: string;
}

export class AssignStaffWarehousesDto {
  @ApiProperty({
    type: [String],
    maxItems: 100,
    description:
      'Replace active assignments. An empty array revokes all assignments.',
  })
  @IsArray({ message: i18nMessage('validation.array') })
  @ArrayMaxSize(100, {
    message: i18nMessage('validation.arrayMaxSize', { max: 100 }),
  })
  @ArrayUnique(
    (id: unknown) => (typeof id === 'string' ? id.toLowerCase() : id),
    { message: i18nMessage('validation.arrayUnique') },
  )
  @IsUUID('4', { each: true, message: i18nMessage('validation.uuid') })
  warehouseIds!: string[];
}

export class PlatformStaffResponseDto {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() fullName!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ type: [String] }) warehouseIds!: string[];
}

export class StaffWarehouseOptionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
}
