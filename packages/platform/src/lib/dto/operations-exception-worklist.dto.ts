import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import { ExceptionCollectionDto } from './operations-exception.dto';

export const WORKLIST_STATES = [
  'ACTIVE',
  'OPEN',
  'ASSIGNED',
  'RESOLVED',
  'ALL',
] as const;
export type WorklistState = (typeof WORKLIST_STATES)[number];

export const WORKLIST_OWNERSHIPS = ['ALL', 'MINE', 'UNASSIGNED'] as const;
export type WorklistOwnership = (typeof WORKLIST_OWNERSHIPS)[number];

export const WORKLIST_SOURCES = ['OPERATIONS', 'SLA'] as const;
export type WorklistSource = (typeof WORKLIST_SOURCES)[number];

export const WORKLIST_OPS_TYPES = [
  'ORDER',
  'DISPATCH',
  'PICK_WAVE',
  'QUEUE',
  'OTHER',
] as const;
export type WorklistOpsType = (typeof WORKLIST_OPS_TYPES)[number];

export const WORKLIST_SLA_REASONS = [
  'SLA.HANDOVER_OVERDUE',
  'SLA.TRACKING_STALLED',
  'DISPATCH.LABEL_RETRIES_EXHAUSTED',
] as const;
export type WorklistSlaReason = (typeof WORKLIST_SLA_REASONS)[number];

export const WORKLIST_PRIMARY_ACTIONS = [
  'OPEN_WORKFLOW_STEP',
  'CORRECT_ADDRESS',
  'CLAIM_SLA',
  'RETRY_LABEL',
  'VIEW_DETAIL',
] as const;
export type WorklistPrimaryAction = (typeof WORKLIST_PRIMARY_ACTIONS)[number];

export const WORKLIST_WORKFLOW_STEPS = [
  'PICKING',
  'PACKING',
  'HANDOVER',
] as const;
export type WorklistWorkflowStep = (typeof WORKLIST_WORKFLOW_STEPS)[number];

export const WORKLIST_OWNERSHIP_RELATIONS = [
  'MINE',
  'OTHER',
  'UNASSIGNED',
] as const;
export type WorklistOwnershipRelation =
  (typeof WORKLIST_OWNERSHIP_RELATIONS)[number];

export const WORKLIST_ITEM_STATUSES = ['OPEN', 'ASSIGNED', 'RESOLVED'] as const;
export type WorklistItemStatus = (typeof WORKLIST_ITEM_STATUSES)[number];

export class ExceptionWorklistQueryDto {
  @ApiPropertyOptional({
    enum: WORKLIST_STATES,
    default: 'ACTIVE',
    description: 'ACTIVE includes both OPEN and ASSIGNED items.',
  })
  @IsOptional()
  @IsIn(WORKLIST_STATES)
  state?: WorklistState;

  @ApiPropertyOptional({
    enum: WORKLIST_OWNERSHIPS,
    default: 'ALL',
  })
  @IsOptional()
  @IsIn(WORKLIST_OWNERSHIPS)
  ownership?: WorklistOwnership;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('loose')
  warehouseId?: string;

  @ApiPropertyOptional({ enum: WORKLIST_SOURCES })
  @IsOptional()
  @IsIn(WORKLIST_SOURCES)
  source?: WorklistSource;

  @ApiPropertyOptional({
    enum: WORKLIST_OPS_TYPES,
    description: 'Operations source sub-filter; incompatible with source=SLA.',
  })
  @IsOptional()
  @IsIn(WORKLIST_OPS_TYPES)
  type?: WorklistOpsType;

  @ApiPropertyOptional({
    enum: WORKLIST_SLA_REASONS,
    description: 'SLA source sub-filter; incompatible with source=OPERATIONS.',
  })
  @IsOptional()
  @IsIn(WORKLIST_SLA_REASONS)
  reason?: WorklistSlaReason;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Optional exception ID, aggregate ID, or fulfillment order ID to surface even outside page 1.',
  })
  @IsOptional()
  @IsUUID('loose')
  highlight?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @ApiPropertyOptional({
    maxLength: 512,
    description: 'Opaque filter-bound keyset cursor from the previous page.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;
}

export class ExceptionWorklistCountsDto {
  @ApiProperty({ minimum: 0 })
  all!: number;

  @ApiProperty({ minimum: 0 })
  mine!: number;

  @ApiProperty({ minimum: 0 })
  unassigned!: number;
}

export class ExceptionWorklistWarehouseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  name!: string;
}

export class ExceptionWorklistItemActionsDto {
  @ApiProperty({ enum: WORKLIST_PRIMARY_ACTIONS })
  primaryKind!: WorklistPrimaryAction;

  @ApiProperty({ enum: WORKLIST_WORKFLOW_STEPS, nullable: true })
  workflowStep!: WorklistWorkflowStep | null;

  @ApiProperty()
  canCorrectAddress!: boolean;

  @ApiProperty()
  canClaimSla!: boolean;

  @ApiProperty()
  canRetryLabel!: boolean;

  @ApiProperty()
  canManageOperations!: boolean;
}

export class ExceptionWorklistItemDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: WORKLIST_SOURCES })
  source!: WorklistSource;

  @ApiProperty()
  hasOperationsDetail!: boolean;

  @ApiProperty({ enum: WORKLIST_OPS_TYPES })
  type!: WorklistOpsType;

  @ApiProperty()
  reasonCode!: string;

  @ApiProperty({ enum: WORKLIST_ITEM_STATUSES })
  status!: WorklistItemStatus;

  @ApiProperty({ minimum: 1, maximum: 4 })
  priorityTier!: number;

  @ApiProperty({ minimum: 1 })
  version!: number;

  @ApiProperty()
  reference!: string;

  @ApiProperty()
  aggregateType!: string;

  @ApiProperty({ format: 'uuid' })
  aggregateId!: string;

  @ApiProperty({ nullable: true })
  orderCode!: string | null;

  @ApiProperty({ nullable: true })
  parcelNo!: number | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  fulfillmentOrderId!: string | null;

  @ApiProperty({ nullable: true })
  fulfillmentStatus!: string | null;

  @ApiProperty({ nullable: true })
  trackingNumber!: string | null;

  @ApiProperty({ format: 'uuid', nullable: true })
  warehouseId!: string | null;

  @ApiProperty({ nullable: true })
  warehouseCode!: string | null;

  @ApiProperty({ nullable: true })
  warehouseName!: string | null;

  @ApiProperty({ type: String, nullable: true, format: 'uuid' })
  sellerId!: string | null;

  @ApiProperty({ nullable: true })
  sellerName!: string | null;

  @ApiProperty({ nullable: true })
  sourceStatus!: string | null;

  @ApiProperty({ enum: WORKLIST_OWNERSHIP_RELATIONS })
  ownership!: WorklistOwnershipRelation;

  @ApiProperty()
  isAssigned!: boolean;

  @ApiProperty()
  isAssignedToMe!: boolean;

  @ApiProperty()
  hasAddressErrorEvidence!: boolean;

  @ApiProperty()
  isLabelRetryScheduled!: boolean;

  @ApiProperty({ format: 'date-time', nullable: true })
  readyAt!: string | null;

  @ApiProperty({ format: 'date-time', nullable: true })
  deadline!: string | null;

  @ApiProperty({ format: 'date-time', nullable: true })
  lastProgressAt!: string | null;

  @ApiProperty({ nullable: true })
  stallHours!: number | null;

  @ApiProperty({ nullable: true })
  resolution!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;

  @ApiProperty({ type: () => ExceptionWorklistItemActionsDto })
  actions!: ExceptionWorklistItemActionsDto;
}

export class ExceptionWorklistDto {
  @ApiProperty({ type: () => [ExceptionWorklistItemDto] })
  items!: ExceptionWorklistItemDto[];

  @ApiProperty({ nullable: true })
  nextCursor!: string | null;

  @ApiProperty({ type: () => ExceptionWorklistCountsDto })
  counts!: ExceptionWorklistCountsDto;

  @ApiProperty({ type: () => [ExceptionWorklistWarehouseDto] })
  warehouses!: ExceptionWorklistWarehouseDto[];

  @ApiProperty({ type: () => ExceptionCollectionDto })
  collection!: ExceptionCollectionDto;

  @ApiProperty({ type: () => ExceptionWorklistItemDto, nullable: true })
  focusedItem!: ExceptionWorklistItemDto | null;
}
