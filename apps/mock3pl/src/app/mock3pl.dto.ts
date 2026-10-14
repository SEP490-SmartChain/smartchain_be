import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
} from 'class-validator';

export const MOCK_CARRIERS = ['GHN', 'GHTK', 'VIETTEL_POST'] as const;
export type MockCarrier = (typeof MOCK_CARRIERS)[number];
export class MockShipmentDto {
  @ApiProperty() @Matches(/^[a-zA-Z0-9_-]{1,64}$/) scenarioId!: string;
  @ApiProperty() @Matches(/^[a-zA-Z0-9_-]{1,64}$/) accountRef!: string;
  @ApiProperty() @Matches(/^[a-zA-Z0-9_-]{1,64}$/) packageRef!: string;
  @ApiProperty({ minimum: 1, maximum: 2000000 })
  @IsInt()
  @Min(1)
  @Max(2000000)
  weightGram!: number;
  @ApiProperty() @Matches(/^\d{1,4}(\.\d{1,2})?$/) lengthCm!: string;
  @ApiProperty() @Matches(/^\d{1,4}(\.\d{1,2})?$/) widthCm!: string;
  @ApiProperty() @Matches(/^\d{1,4}(\.\d{1,2})?$/) heightCm!: string;
  @ApiProperty({ description: 'Exact integer VND, string' })
  @Matches(/^\d{1,14}$/)
  codVnd!: string;
}
export class MockProfileDto {
  @ApiProperty({
    description:
      'Simulated purchase transport fee; test fixture, not a production tariff',
  })
  @Matches(/^\d{1,14}$/)
  shippingFeeVnd = '19000';
  @ApiProperty() @IsInt() @Min(1) @Max(2147483647) seed = 1;
  @ApiProperty() @IsNumber() @Min(0) @Max(1) errorRate = 0;
  @ApiProperty() @IsNumber() @Min(0) @Max(1) timeoutRate = 0;
  @ApiProperty() @IsNumber() @Min(0) @Max(1) returnRate = 0;
  @ApiProperty() @IsIn(['BEFORE_COMMIT', 'AFTER_COMMIT']) timeoutStage:
    | 'BEFORE_COMMIT'
    | 'AFTER_COMMIT' = 'BEFORE_COMMIT';
  @ApiProperty() @IsInt() @Min(0) @Max(60000) latencyMs = 0;
  @ApiProperty() @IsInt() @Min(1) @Max(60000) timeoutMs = 15000;
  @ApiProperty() @IsInt() @Min(100) @Max(60000) trackingIntervalMs = 1000;
  @ApiProperty({ description: 'Mock purchase return cost, configurable' })
  @Matches(/^\d{1,14}$/)
  returnFeeVnd = '10000';
}
export class MockLookupDto {
  @ApiProperty() @Matches(/^[a-zA-Z0-9_-]{1,64}$/) scenarioId!: string;
  @ApiProperty() @Matches(/^[a-zA-Z0-9_-]{1,64}$/) accountRef!: string;
  @ApiProperty() @Matches(/^[a-zA-Z0-9_-]{1,64}$/) packageRef!: string;
}
export class MockScenarioDto {
  @ApiProperty() @Matches(/^[a-zA-Z0-9_-]{1,64}$/) scenarioId!: string;
}
export class MockSettlementDto extends MockScenarioDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^[a-zA-Z0-9_-]{1,64}$/)
  batchId = 'demo';
}
