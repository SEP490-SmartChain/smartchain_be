import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CancelOrderDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') operationId!: string;
  @ApiProperty() @IsInt() @Min(1) expectedVersion!: number;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(500) reason!: string;
}
export class CancellationView {
  @ApiProperty() id!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true }) code!: string | null;
}

export class CancellationCandidatesQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  cursor?: string;
}
export class CancellationCandidateView {
  @ApiProperty() id!: string;
  @ApiProperty() orderCode!: string;
  @ApiProperty() sellerName!: string;
  @ApiProperty({ type: [String] }) warehouses!: string[];
  @ApiProperty() status!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ nullable: true }) holdReason!: string | null;
}
export class CancellationCandidatesView {
  @ApiProperty({ type: [CancellationCandidateView] })
  items!: CancellationCandidateView[];
  @ApiProperty({ nullable: true }) nextCursor!: string | null;
}
