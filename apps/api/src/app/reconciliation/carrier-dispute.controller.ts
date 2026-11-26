import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  DISPUTE_STATUSES,
  SettlementReviewService,
  type DisputeStatus,
} from '@orca/reconciliation';

class OpenDisputeDto {
  @ApiProperty()
  @IsUUID()
  batchId!: string;
  @ApiProperty({ type: [Number], minItems: 1, maxItems: 500 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  rowNumbers!: number[];
  @ApiPropertyOptional({ description: 'Carrier ticket reference, if any' })
  @IsOptional()
  @IsString()
  @Length(1, 100)
  externalTicketRef?: string;
  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @Length(1, 2000)
  note?: string;
}

class CodResolutionDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  rowNumber!: number;
  @ApiProperty({ description: 'Agreed gross COD, including withheld freight' })
  @IsString()
  @Matches(/^(0|[1-9]\d{0,17})$/)
  amountVnd!: string;
}

class UpdateDisputeDto {
  @ApiPropertyOptional({ type: [CodResolutionDto], maxItems: 500 })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => CodResolutionDto)
  codResolutions?: CodResolutionDto[];
  @ApiProperty({ minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;
  @ApiPropertyOptional({ enum: DISPUTE_STATUSES })
  @IsOptional()
  @IsIn(DISPUTE_STATUSES)
  status?: DisputeStatus;
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 100)
  externalTicketRef?: string;
  @ApiPropertyOptional({
    description: 'Integer VND agreed with the carrier; required to resolve',
  })
  @IsOptional()
  @IsString()
  @Matches(/^(0|[1-9]\d{0,17})$/)
  resolvedAmountVnd?: string;
  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @Length(1, 2000)
  note?: string;
}

class DisputeQueryDto {
  @ApiPropertyOptional({ enum: DISPUTE_STATUSES })
  @IsOptional()
  @IsIn(DISPUTE_STATUSES)
  status?: DisputeStatus;
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  batchId?: string;
  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit = 20;
  @ApiPropertyOptional({ description: 'nextCursor from the previous page' })
  @IsOptional()
  @IsDateString()
  before?: string;
}

/** UC-143: carrier settlement disputes; no ticket API is assumed, manual submission is recorded. */
@ApiTags('reconciliation')
@ApiBearerAuth()
@Controller('v1/reconciliation/carrier-disputes')
@RequireRoles('ORCA_ACCOUNTANT')
export class CarrierDisputeController {
  constructor(private readonly review: SettlementReviewService) {}

  @Post()
  @RequireOrcaAction('reconciliation.update')
  @ApiOperation({
    summary:
      'UC-143: open a carrier dispute from discrepancy rows of one batch (a row is disputed once)',
  })
  open(@CurrentUser() actor: AuthPrincipal, @Body() body: OpenDisputeDto) {
    return this.review.openDispute(
      orcaDatabaseContext(actor, 'reconciliation.update'),
      body.batchId,
      body.rowNumbers,
      body.externalTicketRef?.trim() || undefined,
      body.note?.trim() || undefined,
    );
  }

  @Get()
  @RequireOrcaAction('reconciliation.read')
  @ApiOperation({ summary: 'UC-143: list disputes by status and batch' })
  list(@CurrentUser() actor: AuthPrincipal, @Query() query: DisputeQueryDto) {
    return this.review.listDisputes(
      orcaDatabaseContext(actor, 'reconciliation.read'),
      { status: query.status, batchId: query.batchId },
      query.limit,
      query.before,
    );
  }

  @Get(':id')
  @RequireOrcaAction('reconciliation.read')
  @ApiOperation({
    summary: 'UC-143: dispute detail with disputed rows and correspondence',
  })
  detail(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.review.disputeDetail(
      orcaDatabaseContext(actor, 'reconciliation.read'),
      id,
    );
  }

  @Patch(':id')
  @RequireOrcaAction('reconciliation.update')
  @ApiOperation({
    summary:
      'UC-143: resolve with explicit per-row COD allocations and verified remittance; credit and adjustment commit together',
  })
  update(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateDisputeDto,
  ) {
    return this.review.updateDispute(
      orcaDatabaseContext(actor, 'reconciliation.update'),
      id,
      {
        expectedVersion: body.expectedVersion,
        status: body.status,
        externalTicketRef: body.externalTicketRef?.trim() || undefined,
        resolvedAmountVnd: body.resolvedAmountVnd,
        codResolutions: body.codResolutions,
        note: body.note?.trim() || undefined,
      },
    );
  }
}
