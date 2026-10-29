import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class OrderVersionDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}

export class OrderCorrectionDto extends OrderVersionDto {
  @ApiProperty()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  recipientName!: string;

  @ApiProperty()
  @Matches(/^0\d{9}$/)
  recipientPhone!: string;

  @ApiProperty()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  recipientAddress!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  toProvinceCode!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  toWardCode!: string;
}
export class OrderTransitionView {
  @ApiProperty() id!: string;
  @ApiProperty() status!: string;
  @ApiProperty() version!: number;
}
