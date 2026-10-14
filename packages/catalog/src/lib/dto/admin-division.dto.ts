import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';

import type { CursorPaginatedData } from '@smartchain/shared';
import {
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';

export class AdminDivisionQueryDto {
  @ApiPropertyOptional({ description: 'Tìm theo tên (không phân biệt dấu)' })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  search?: string;
  @ApiPropertyOptional({ description: 'Mã đơn vị cuối của trang trước' })
  @IsOptional()
  @IsString()
  @Matches(/^[0-9]{1,10}$/)
  cursor?: string;
  @ApiPropertyOptional({ minimum: 1, maximum: 500, default: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class AdminDivisionResponseDto {
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['PROVINCE', 'DISTRICT', 'WARD'] }) type!: string;
  @ApiProperty({ nullable: true, type: String }) parentCode!: string | null;
}

// Project list contract: the HTTP interceptor moves `pagination` into `meta.pagination`.
export type AdminDivisionPage = CursorPaginatedData<AdminDivisionResponseDto>;
