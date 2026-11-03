import { ApiProperty } from '@nestjs/swagger';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
export class WithdrawalOptionsQueryDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @Length(110, 110)
  cursor?: string;
}

export class WithdrawalAddressDto {
  @ApiProperty() @IsString() @Length(1, 150) recipientName!: string;
  @ApiProperty() @Matches(/^0[0-9]{9}$/) recipientPhone!: string;
  @ApiProperty() @IsString() @Length(5, 500) address!: string;
  @ApiProperty() @IsString() @Length(2, 2) provinceCode!: string;
  @ApiProperty() @IsString() @Length(5, 5) wardCode!: string;
  @ApiProperty({ minimum: 0, maximum: 2147483646 })
  @IsInt()
  @Min(0)
  @Max(2147483646)
  expectedVersion!: number;
}
export class CreateWithdrawalDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  @Length(3, 1000)
  reason?: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') clientRequestId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') warehouseId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') productId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') lotId!: string;
  @ApiProperty({ minimum: 1, maximum: 1000000 })
  @IsInt()
  @Min(1)
  @Max(1000000)
  qty!: number;
  @ApiProperty({ minimum: 1, maximum: 2147483647 })
  @IsInt()
  @Min(1)
  @Max(2147483647)
  addressVersion!: number;
}
