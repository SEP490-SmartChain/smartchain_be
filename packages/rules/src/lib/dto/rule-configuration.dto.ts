import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CursorPaginationQueryDto,
  type RoutingTargetKind,
} from '@smartchain/shared';
import { RULE_TYPES, type RuleType } from '../domain/rule-engine.types';

export class RuleListQueryDto extends CursorPaginationQueryDto {
  @ApiPropertyOptional({ enum: RULE_TYPES })
  @IsOptional()
  @IsIn(RULE_TYPES)
  kind?: RuleType;
}

export class RuleTargetQueryDto extends CursorPaginationQueryDto {
  @ApiProperty({ enum: ['WAREHOUSE', 'CARRIER_SERVICE'] })
  @IsIn(['WAREHOUSE', 'CARRIER_SERVICE'])
  kind!: RoutingTargetKind;
}
export class RuleTargetResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
}

export class CreateRuleDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Client-generated key retained across retries. Becomes the new rule ID.',
  })
  @IsUUID()
  operationKey!: string;

  @ApiProperty({
    type: Object,
    description:
      'name (3–150), kind ALLOCATION/CARRIER, warehouseId and exceptionTenantId UUID or null, priority 0–2147483647, condition AST and kind-specific action. See SS-1085 contract.',
  })
  @IsObject()
  definition!: Record<string, unknown>;

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class RuleVersionCommandDto {
  @ApiProperty({ minimum: 1, maximum: 2147483646 })
  @IsInt()
  @Min(1)
  @Max(2147483646)
  expectedVersion!: number;

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class EditRuleDto extends RuleVersionCommandDto {
  @ApiProperty({
    type: Object,
    description:
      'Complete replacement of the draft definition. Kind and warehouse scope are immutable.',
  })
  @IsObject()
  definition!: Record<string, unknown>;
}

export class RollbackRuleDto extends RuleVersionCommandDto {
  @ApiProperty({ minimum: 1, maximum: 2147483646 })
  @IsInt()
  @Min(1)
  @Max(2147483646)
  targetVersion!: number;
}

export class RulePriorityDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id!: string;

  @ApiProperty({ minimum: 1, maximum: 2147483646 })
  @IsInt()
  @Min(1)
  @Max(2147483646)
  expectedVersion!: number;

  @ApiProperty({ minimum: 0, maximum: 2147483647 })
  @IsInt()
  @Min(0)
  @Max(2147483647)
  priority!: number;
}

export class ReorderRulesDto {
  @ApiProperty({ type: [RulePriorityDto], minItems: 1, maxItems: 500 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => RulePriorityDto)
  entries!: RulePriorityDto[];

  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class RuleResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: RULE_TYPES }) kind!: RuleType;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) warehouseId!:
    | string
    | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  exceptionTenantId!: string | null;
  @ApiProperty() priority!: number;
  @ApiProperty({ type: Object }) condition!: object;
  @ApiProperty({ type: Object }) action!: object;
  @ApiProperty() version!: number;
  @ApiProperty({ type: Number, nullable: true }) publishedVersion!:
    | number
    | null;
  @ApiProperty() isEnabled!: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class RuleHistoryResponseDto {
  @ApiProperty() version!: number;
  @ApiProperty({ type: Object }) definition!: object;
  @ApiProperty({
    enum: [
      'CREATE',
      'EDIT',
      'PUBLISH',
      'DISABLE',
      'ROLLBACK',
      'DELETE',
      'REORDER',
    ],
  })
  operation!: string;
  @ApiProperty() reason!: string;
  @ApiProperty({ format: 'uuid' }) createdBy!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}
