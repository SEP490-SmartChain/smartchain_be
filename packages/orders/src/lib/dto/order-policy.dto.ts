import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsUUID,
  Matches,
  Min,
  ValidateIf,
} from 'class-validator';

export class OrderPolicyVersionDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number;
}

export class ConfirmOrderHoldDto extends OrderPolicyVersionDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Held shipment for a packed Excel order.',
  })
  @ValidateIf((_: object, value: unknown) => value !== undefined)
  @IsUUID('4')
  shipmentId?: string;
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
export class SellerDispatchPolicyDto extends OrderPolicyVersionDto {
  @ApiProperty()
  @IsBoolean()
  autoConfirm!: boolean;
}

export class SellerDispatchPolicyView {
  @ApiProperty() autoConfirm!: boolean;
  @ApiProperty() version!: number;
}

export class OrderPolicyTransitionView {
  @ApiProperty() id!: string;
  @ApiProperty() status!: string;
  @ApiProperty() version!: number;
}
