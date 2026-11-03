import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsObject, IsOptional } from 'class-validator';

import { RULE_TYPES, type RuleType } from '../domain/rule-engine.types';
import { SIMULATION_OUTCOMES } from '../domain/rule-simulation';

class SimulationSampleDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Synthetic seller reference for rule matching; never authentication or DB tenant context.',
  })
  sellerId!: string;
  @ApiPropertyOptional({ maxLength: 128 }) provinceCode?: string;
  @ApiPropertyOptional({ maxLength: 128 }) wardCode?: string;
  @ApiPropertyOptional({ format: 'uuid' }) warehouseId?: string;
  @ApiPropertyOptional({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
  weightG?: number;
  @ApiPropertyOptional({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
  itemCount?: number;
  @ApiPropertyOptional({ pattern: '^(0|[1-9]\\d{0,17})$', example: '100000' })
  codAmountVnd?: string;
  @ApiPropertyOptional() isCod?: boolean;
}
class SimulationCandidateDto {
  @ApiProperty({ format: 'uuid' }) ruleId!: string;
  @ApiProperty({ minimum: 1, maximum: 2147483646 }) version!: number;
}
export class RuleSimulationDto {
  @ApiProperty({ enum: RULE_TYPES })
  @IsIn(RULE_TYPES)
  kind!: RuleType;
  @ApiProperty({ type: SimulationSampleDto })
  @IsObject()
  sample!: Record<string, unknown>;
  @ApiPropertyOptional({
    type: SimulationCandidateDto,
    description:
      'Replace one effective policy with an exact saved draft or historical version. Does not publish it.',
  })
  @IsOptional()
  @IsObject()
  candidate?: Record<string, unknown>;
  @ApiPropertyOptional({
    type: Object,
    description:
      'UC-77 mock order/stock snapshot or UC-98 mock parcel/tariff snapshot. Never reads operational stock or tariffs; results are labelled SIMULATED_INPUT. See SS-1089-RULE-SIMULATOR.md for the bounded schema.',
  })
  @IsOptional()
  @IsObject()
  projection?: Record<string, unknown>;
}
class SimulationTraceDto {
  @ApiProperty({ format: 'uuid' }) ruleId!: string;
  @ApiProperty() ruleVersion!: number;
  @ApiProperty() name!: string;
  @ApiProperty() priority!: number;
  @ApiProperty({ enum: ['SELLER_EXCEPTION', 'GLOBAL'] }) scope!: string;
  @ApiProperty({ enum: SIMULATION_OUTCOMES }) outcome!: string;
  @ApiProperty({ type: [String] }) missingFields!: string[];
}
class SimulationMatchDto {
  @ApiProperty({ format: 'uuid' }) ruleId!: string;
  @ApiProperty() ruleVersion!: number;
  @ApiProperty() name!: string;
  @ApiProperty() priority!: number;
  @ApiProperty({ enum: ['SELLER_EXCEPTION', 'GLOBAL'] }) scope!: string;
  @ApiProperty({
    type: Object,
    description:
      'Allocation strategy or carrierServiceId with ordered fallbackServiceIds.',
  })
  action!: object;
}
class SimulationCarrierDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ['PRIMARY', 'FALLBACK'] }) role!: string;
}
export class RuleSimulationResponseDto {
  @ApiProperty({ enum: RULE_TYPES }) kind!: RuleType;
  @ApiProperty({ enum: ['PUBLISHED', 'SAVED_VERSION'] }) mode!: string;
  @ApiProperty({ type: SimulationMatchDto, nullable: true })
  match!: SimulationMatchDto | null;
  @ApiProperty({ type: [SimulationTraceDto], maxItems: 500 })
  trace!: SimulationTraceDto[];
  @ApiProperty({ type: [SimulationCarrierDto], maxItems: 11 })
  carrierServices!: SimulationCarrierDto[];
  @ApiProperty({
    type: [String],
    enum: ['ALLOCATION_PREVIEW', 'CARRIER_QUOTE'],
    description:
      'Unavailable downstream projections. No warehouse selection, FEFO split or price is fabricated.',
  })
  pending!: string[];
  @ApiPropertyOptional({
    type: Object,
    description:
      'Synthetic allocation plan, FEFO eligibility and COD split; basis=SIMULATED_INPUT. Never a reservation.',
  })
  allocation?: object;
  @ApiPropertyOptional({
    type: Object,
    description:
      'Synthetic tariff calculation and ordered fallback; basis=SIMULATED_INPUT. No private tariff read or booking.',
  })
  carrierQuote?: object;
}
