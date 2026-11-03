import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsDefined,
  IsInt,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class VisualZoneDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') zoneId!: string;
  @ApiProperty() @IsInt() @Min(0) @Max(255) x!: number;
  @ApiProperty() @IsInt() @Min(0) @Max(255) z!: number;
  @ApiProperty() @IsInt() @Min(3) @Max(128) width!: number;
  @ApiProperty() @IsInt() @Min(3) @Max(128) depth!: number;
}
export class VisualBinDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') binId!: string;
  @ApiProperty() @IsInt() @Min(0) @Max(127) x!: number;
  @ApiProperty() @IsInt() @Min(0) @Max(127) z!: number;
}
export class VisualPlanDto {
  @ApiProperty({ enum: [1] }) @Equals(1) schemaVersion!: 1;
  @ApiProperty() @IsInt() @Min(16) @Max(256) width!: number;
  @ApiProperty() @IsInt() @Min(16) @Max(256) depth!: number;
  @ApiProperty({ type: [VisualZoneDto], maxItems: 100 })
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique((zone: VisualZoneDto) => zone.zoneId)
  @ValidateNested({ each: true })
  @Type(() => VisualZoneDto)
  zones!: VisualZoneDto[];
  @ApiProperty({ type: [VisualBinDto], maxItems: 1000 })
  @IsArray()
  @ArrayMaxSize(1000)
  @ArrayUnique((bin: VisualBinDto) => bin.binId)
  @ValidateNested({ each: true })
  @Type(() => VisualBinDto)
  bins!: VisualBinDto[];
}
export class SaveVisualLayoutDto {
  @ApiProperty({
    description: '0 for an unsaved plan; otherwise the last read revision.',
  })
  @IsInt()
  @Min(0)
  @Max(2147483646)
  expectedRevision!: number;
  @ApiProperty({ type: VisualPlanDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => VisualPlanDto)
  plan!: VisualPlanDto;
}

export class VisualLayoutResponseDto {
  @ApiProperty() revision!: number;
  @ApiProperty({ type: VisualPlanDto, nullable: true })
  plan!: VisualPlanDto | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  savedAt!: Date | null;
}
