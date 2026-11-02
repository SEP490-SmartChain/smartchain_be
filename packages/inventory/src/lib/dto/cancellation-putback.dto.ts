import { ApiProperty } from '@nestjs/swagger';
import {
  IsInt,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class CancellationPutbackDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') operationId!: string;
  @ApiProperty() @IsInt() @Min(1) expectedVersion!: number;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(150) binCode!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(150) sku!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(150) lotCode!: string;
  @ApiProperty() @IsInt() @Min(1) qty!: number;
}
class CancellationPutbackTaskView {
  @ApiProperty() id!: string;
  @ApiProperty() qty!: number;
  @ApiProperty() version!: number;
  @ApiProperty() lotCode!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() binCode!: string;
}
export class CancellationPutbackPageView {
  @ApiProperty({ type: [CancellationPutbackTaskView] })
  items!: CancellationPutbackTaskView[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
export class CancellationPutbackEffectView {
  @ApiProperty() stockId!: string;
  @ApiProperty() onHandQty!: number;
  @ApiProperty() reservedQty!: number;
}
