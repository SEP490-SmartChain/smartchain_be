import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsInt, Matches, Min } from 'class-validator';

export class OrderPolicyVersionDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}

export class OrderPolicyDto extends OrderPolicyVersionDto {
  @ApiProperty()
  @IsBoolean()
  holdRiskyCod!: boolean;

  @ApiProperty({ example: '1000000', description: 'Positive integer VND' })
  @Matches(/^[1-9]\d{0,11}$/)
  holdCodMinAmount!: string;
}

export class OrderPolicyView {
  @ApiProperty() holdRiskyCod!: boolean;
  @ApiProperty() holdCodMinAmount!: string;
  @ApiProperty() version!: number;
}
export class OrderPolicyTransitionView {
  @ApiProperty() id!: string;
  @ApiProperty() status!: string;
  @ApiProperty() version!: number;
}
