import { MOCK_SCENARIOS } from './mock-scenarios';

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  MaxLength,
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
export class MockQuoteDto {
  @ApiProperty() @Matches(/^[a-zA-Z0-9_-]{1,64}$/) scenarioId!: string;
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
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  originProvince?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  destinationProvince?: string;
}
export class MockShipmentDto extends MockQuoteDto {
  @ApiPropertyOptional({ enum: MOCK_SCENARIOS })
  @IsOptional()
  @IsIn(MOCK_SCENARIOS)
  scenarioCode?: (typeof MOCK_SCENARIOS)[number];
  @ApiProperty() @Matches(/^[a-zA-Z0-9_-]{1,64}$/) accountRef!: string;
  @ApiProperty() @Matches(/^[a-zA-Z0-9_-]{1,64}$/) packageRef!: string;
}
export class MockProfileDto {
  @ApiProperty({ enum: ['AUTO', ...MOCK_SCENARIOS] })
  @IsIn(['AUTO', ...MOCK_SCENARIOS])
  scenarioCode: 'AUTO' | (typeof MOCK_SCENARIOS)[number] = 'AUTO';
  @ApiProperty({
    description:
      'Comma-separated CODE:weight pairs; deterministic seeded selection',
  })
  @IsString()
  @MaxLength(500)
  scenarioMix = 'HAPPY:1';
  @ApiProperty() @Matches(/^\d{1,14}$/) addressChangeFeeVnd = '5000';
  @ApiProperty({
    description:
      'Simulated purchase transport fee; test fixture, not a production tariff',
  })
  @Matches(/^\d{1,14}$/)
  shippingFeeVnd = '19000';
  @ApiProperty() @Matches(/^\d{1,14}$/) intraRegionFeeVnd = '25000';
  @ApiProperty() @Matches(/^\d{1,14}$/) interRegionFeeVnd = '35000';
  @ApiProperty() @Matches(/^\d{1,14}$/) additionalWeightFeeVnd = '2500';
  @ApiProperty() @IsInt() @Min(1) @Max(2000000) includedWeightG = 1000;
  @ApiProperty() @IsInt() @Min(1) @Max(2000000) weightStepG = 500;
  @ApiProperty() @IsInt() @Min(0) @Max(10000) codFeeBasisPoints = 0;
  @ApiProperty({
    description:
      'Comma-separated simulator province names; not a production geography registry',
  })
  @IsString()
  @MaxLength(2000)
  northProvinces = 'Hà Nội,Hải Phòng,Quảng Ninh';
  @ApiProperty() @IsString() @MaxLength(2000) centralProvinces =
    'Đà Nẵng,Huế,Khánh Hòa';
  @ApiProperty() @IsString() @MaxLength(2000) southProvinces =
    'Hồ Chí Minh,Đồng Nai,Cần Thơ';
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

export const MOCK_EVENT_CODES = [
  'PICKUP_ASSIGNED',
  'PICKUP_FAILED',
  'PICKED_UP',
  'AT_HUB',
  'LINEHAUL',
  'OUT_FOR_DELIVERY',
  'DELIVERY_FAILED',
  'DELIVERED',
  'RETURNING',
  'RETURNED',
  'LOST',
  'DAMAGED',
  'REWEIGH',
  'COD_SHORT',
  'ADDRESS_CHANGE',
  'SLA_BREACH',
] as const;
export class MockManualEventDto extends MockScenarioDto {
  @ApiProperty() @Matches(/^[A-Za-z0-9:_-]{1,64}$/) requestRef!: string;
  @ApiProperty({ enum: MOCK_EVENT_CODES })
  @IsIn(MOCK_EVENT_CODES)
  eventCode!: (typeof MOCK_EVENT_CODES)[number];
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^[A-Z0-9_]{1,64}$/)
  reasonCode?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^[A-Za-z0-9_.-]{1,64}$/)
  courierCode?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^[A-Za-z0-9_.-]{1,64}$/)
  hubCode?: string;
  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  attempt?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(2000000)
  weightGram?: number;
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(/^\d{1,14}$/)
  codCollectedVnd?: string;
}
export class MockPauseDto extends MockScenarioDto {
  @ApiProperty() @IsBoolean() paused!: boolean;
}
export class MockFastForwardDto extends MockScenarioDto {
  @ApiPropertyOptional() @IsInt() @Min(1) @Max(12) maxSteps = 12;
  @ApiProperty() @Matches(/^[A-Za-z0-9_-]{1,48}$/) requestRef!: string;
}
