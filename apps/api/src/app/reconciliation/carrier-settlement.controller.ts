import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiPropertyOptional,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';

import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  MAX_SETTLEMENT_FILE_BYTES,
  SettlementBatchService,
} from '@orca/reconciliation';
import { ApplicationError } from '@orca/shared';

interface UploadedSettlement {
  readonly buffer: Buffer;
  readonly originalname: string;
}

class SettlementUploadDto {
  @ApiProperty({ enum: ['GHN', 'GHTK', 'VIETTEL_POST'] })
  @IsIn(['GHN', 'GHTK', 'VIETTEL_POST'])
  carrierCode!: string;
}

class SettlementBatchQueryDto {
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

class SettlementRecordQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit = 50;
  @ApiPropertyOptional({
    description: 'nextCursor (row number) from the previous page',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  afterRow = 0;
  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  exceptionsOnly = false;
}

function safeFileName(name: string | undefined): string {
  const cleaned = (name ?? '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 200);
  return cleaned || 'settlement.csv';
}

@ApiTags('reconciliation')
@ApiBearerAuth()
@Controller('v1/reconciliation/settlement-batches')
@RequireRoles('ORCA_ACCOUNTANT')
export class CarrierSettlementController {
  constructor(private readonly batches: SettlementBatchService) {}

  @Post()
  @RequireOrcaAction('reconciliation.create')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_SETTLEMENT_FILE_BYTES, files: 1, fields: 1 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'carrierCode'],
      properties: {
        file: { type: 'string', format: 'binary' },
        carrierCode: { type: 'string', enum: ['GHN', 'GHTK', 'VIETTEL_POST'] },
      },
    },
  })
  @ApiOperation({
    summary:
      'UC-137: upload a carrier settlement CSV (format v1); the whole file is validated, stored and queued for the worker',
  })
  upload(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: SettlementUploadDto,
    @UploadedFile() file: UploadedSettlement | undefined,
  ) {
    if (!file)
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'RECONCILIATION.FILE_REQUIRED',
        message: 'Attach the carrier settlement file.',
      });
    return this.batches.upload(
      orcaDatabaseContext(actor, 'reconciliation.create'),
      body.carrierCode,
      safeFileName(file.originalname),
      file.buffer,
    );
  }

  @Get()
  @RequireOrcaAction('reconciliation.read')
  @ApiOperation({
    summary: 'UC-141: list settlement batches with progress and totals',
  })
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: SettlementBatchQueryDto,
  ) {
    return this.batches.list(
      orcaDatabaseContext(actor, 'reconciliation.read'),
      query.limit,
      query.before,
    );
  }

  @Get(':batchId/records')
  @RequireOrcaAction('reconciliation.read')
  @ApiOperation({
    summary:
      'UC-141/142: review rows; exceptionsOnly lists unmatched rows and freight/COD discrepancies',
  })
  records(
    @CurrentUser() actor: AuthPrincipal,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Query() query: SettlementRecordQueryDto,
  ) {
    return this.batches.records(
      orcaDatabaseContext(actor, 'reconciliation.read'),
      batchId,
      query.exceptionsOnly,
      query.afterRow,
      query.limit,
    );
  }

  @Post(':batchId/complete')
  @RequireOrcaAction('reconciliation.update')
  @ApiOperation({
    summary:
      'UC-141 + UC-125: complete and lock a processed batch; posts COD_CREDIT once per matched parcel',
  })
  complete(
    @CurrentUser() actor: AuthPrincipal,
    @Param('batchId', ParseUUIDPipe) batchId: string,
  ) {
    return this.batches.complete(
      orcaDatabaseContext(actor, 'reconciliation.update'),
      batchId,
    );
  }
}
