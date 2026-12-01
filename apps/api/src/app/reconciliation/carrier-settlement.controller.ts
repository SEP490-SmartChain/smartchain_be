import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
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
  ApiProduces,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import type { Response } from 'express';
import { I18nLang } from 'nestjs-i18n';
import {
  IsBoolean,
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
  SettlementReviewService,
  settlementExportLanguage,
} from '@orca/reconciliation';
import { ApplicationError } from '@orca/shared';

import { RawResponse } from '../common/http/raw-response.decorator';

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

class CodAgingQueryDto {
  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit = 50;
  @ApiPropertyOptional({
    description: 'nextCursor from the previous aging page',
  })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  after?: string;
}

class ManualMatchDto {
  @ApiProperty({
    description: 'Tracking number of a shipment of the batch carrier',
  })
  @IsString()
  @Matches(/^[A-Za-z0-9._-]{1,64}$/)
  trackingNumber!: string;
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

class RemittanceDto {
  @ApiProperty({ maxLength: 100 })
  @IsString()
  @Length(1, 100)
  bankReference!: string;
  @ApiProperty({ description: 'Verified incoming bank amount, integer VND' })
  @IsString()
  @Matches(/^[1-9]\d{0,17}$/)
  amountVnd!: string;
  @ApiProperty({ format: 'date-time' })
  @IsDateString({ strict: true })
  @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/)
  receivedAt!: string;
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @Length(0, 500)
  evidenceRef?: string;
}

class SepayRemittanceDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Authenticated, unmatched production SePay notification',
  })
  @IsUUID()
  notificationId!: string;
}

class SettlementExportQueryDto {
  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @Transform(({ value }) => value !== false && value !== 'false')
  @IsBoolean()
  exceptionsOnly = true;
}

function decodeOriginalFilename(raw: string): string {
  // Multer decodes multipart Content-Disposition filenames as latin1 by default.
  const hasHighByte = /[\u0080-\u00ff]/.test(raw);
  if (!hasHighByte) return raw;
  const utf8 = Buffer.from(raw, 'latin1').toString('utf8');
  return utf8.includes('\uFFFD') ? raw : utf8;
}

function safeFileName(name: string | undefined): string {
  const decoded = decodeOriginalFilename(name ?? '');
  const ascii = decoded
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
  const cleaned = ascii.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 200);
  return cleaned || 'settlement.csv';
}

@ApiTags('reconciliation')
@ApiBearerAuth()
@Controller('v1/reconciliation/settlement-batches')
@RequireRoles('ORCA_ACCOUNTANT')
export class CarrierSettlementController {
  constructor(
    private readonly batches: SettlementBatchService,
    private readonly review: SettlementReviewService,
  ) {}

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

  @Get('template')
  @RequireOrcaAction('reconciliation.read')
  @RawResponse()
  @ApiOperation({
    summary: 'Download Excel (.xlsx) template for carrier settlement upload',
  })
  @ApiProduces(
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  )
  async template(@Res() response: Response): Promise<void> {
    const buffer = await this.batches.templateWorkbook();
    response.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader(
      'Content-Disposition',
      'attachment; filename="orca-settlement-template.xlsx"',
    );
    response.send(buffer);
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

  @Get('cod-aging')
  @RequireOrcaAction('reconciliation.read')
  @ApiOperation({
    summary:
      'COD aging by carrier and seller; delivered shipments without COD credit',
  })
  codAging(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: CodAgingQueryDto,
  ) {
    return this.review.codAging(
      orcaDatabaseContext(actor, 'reconciliation.read'),
      query.limit,
      query.after,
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

  @Post(':batchId/remittances')
  @RequireOrcaAction('reconciliation.update')
  @ApiOperation({
    summary:
      'UC-127/140: attest and link incoming bank evidence; one reference belongs to one batch',
  })
  linkRemittance(
    @CurrentUser() actor: AuthPrincipal,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() body: RemittanceDto,
  ) {
    const trimmedEvidence = body.evidenceRef?.trim() ?? '';
    const trimmedRef = body.bankReference.trim();
    const evidenceRef =
      trimmedEvidence.length >= 3
        ? trimmedEvidence
        : trimmedEvidence
          ? `${trimmedEvidence} (${trimmedRef})`.slice(0, 500)
          : `REF:${trimmedRef}`.slice(0, 500);
    return this.batches.linkRemittance(
      orcaDatabaseContext(actor, 'reconciliation.update'),
      batchId,
      { ...body, evidenceRef },
    );
  }

  @Get(':batchId/remittances')
  @RequireOrcaAction('reconciliation.read')
  @ApiOperation({
    summary: 'List up to 200 immutable bank evidence links for a batch',
  })
  remittances(
    @CurrentUser() actor: AuthPrincipal,
    @Param('batchId', ParseUUIDPipe) batchId: string,
  ) {
    return this.batches.remittances(
      orcaDatabaseContext(actor, 'reconciliation.read'),
      batchId,
    );
  }

  @Post(':batchId/sepay-remittances')
  @RequireOrcaAction('reconciliation.update')
  @ApiOperation({
    summary:
      'Link an authenticated unmatched production SePay receipt; amount comes from persisted evidence',
  })
  linkSepay(
    @CurrentUser() actor: AuthPrincipal,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Body() body: SepayRemittanceDto,
  ) {
    return this.batches.linkSepay(
      orcaDatabaseContext(actor, 'reconciliation.update'),
      batchId,
      body.notificationId,
    );
  }

  @Post(':batchId/records/:rowNumber/match')
  @RequireOrcaAction('reconciliation.update')
  @ApiOperation({
    summary:
      'UC-140/141: link an unmatched or ambiguous row to one shipment of the batch carrier; the row is reclassified and the override kept as evidence',
  })
  match(
    @CurrentUser() actor: AuthPrincipal,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Param('rowNumber', ParseIntPipe) rowNumber: number,
    @Body() body: ManualMatchDto,
  ) {
    return this.review.manualMatch(
      orcaDatabaseContext(actor, 'reconciliation.update'),
      batchId,
      rowNumber,
      body.trackingNumber,
      body.reason.trim(),
    );
  }

  @Get(':batchId/export')
  @RequireOrcaAction('reconciliation.read')
  @RawResponse()
  @ApiOperation({
    summary:
      'UC-142: stream freight/COD discrepancies (or every row) of a batch as an Excel workbook',
  })
  @ApiProduces(
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  )
  async export(
    @CurrentUser() actor: AuthPrincipal,
    @Param('batchId', ParseUUIDPipe) batchId: string,
    @Query() query: SettlementExportQueryDto,
    @I18nLang() lang: string,
    @Res() response: Response,
  ): Promise<void> {
    await this.review.exportWorkbook(
      orcaDatabaseContext(actor, 'reconciliation.read'),
      batchId,
      query.exceptionsOnly,
      settlementExportLanguage(lang),
      () => {
        response.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        response.setHeader('Cache-Control', 'private, no-store');
        response.setHeader(
          'Content-Disposition',
          `attachment; filename="reconciliation-${batchId}.xlsx"`,
        );
        return response;
      },
    );
  }
}
