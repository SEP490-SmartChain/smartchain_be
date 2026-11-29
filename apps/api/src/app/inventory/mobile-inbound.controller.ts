import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';

import { CurrentUser, RequireRoles, type AuthPrincipal } from '@orca/iam';
import {
  type ConfirmMobilePutawayDto,
  type ConfirmMobileVideoResponseDto,
  type MobileAsnLookupResponseDto,
  type MobileBinLookupResponseDto,
  type MobileCountSubmissionResultDto,
  type MobileInspectionOutcome,
  type MobileInspectionSessionDto,
  type MobilePutawayCompletionDto,
  type MobilePutawayPreparationDto,
  type MobileVideoEvidenceSummaryDto,
  type PresignMobileVideoDto,
  type PresignMobileVideoResponseDto,
  type SubmitMobileCountDto,
  type SubmitMobileCountLineInput,
} from '@orca/inventory';

import { ApiOkEnvelope } from '../common/openapi/api-envelope.decorator';
import { MobileInboundServiceAdapter } from './mobile-inbound.service-adapter';

class MobilePutawayPreparationResponseDto
  implements MobilePutawayPreparationDto
{
  @ApiProperty({ format: 'uuid' }) asnId!: string;
  @ApiProperty({ format: 'uuid' }) receiptId!: string;
  @ApiProperty() receiptVersion!: number;
  @ApiProperty({ enum: ['READY', 'WAITING', 'BLOCKED', 'NO_PUTAWAY'] })
  status!: MobilePutawayPreparationDto['status'];
  @ApiProperty({ type: String, nullable: true })
  reason!: MobilePutawayPreparationDto['reason'];
}

type JsonObject = Record<string, unknown>;

function isRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidInput(message: string): HttpException {
  return new HttpException(
    { code: 'INBOUND.MOBILE_INVALID_INPUT', message },
    400,
  );
}

function readString(body: JsonObject, field: string): string {
  const value = body[field];
  if (typeof value !== 'string') {
    throw invalidInput(`Field ${field} must be a string.`);
  }
  return value;
}

function readOptionalString(
  body: JsonObject,
  field: string,
): string | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw invalidInput(`Field ${field} must be a string.`);
  }
  return value;
}

function readInteger(body: JsonObject, field: string): number {
  const value = body[field];
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw invalidInput(`Field ${field} must be an integer.`);
  }
  return value;
}

function readOptionalInteger(
  body: JsonObject,
  field: string,
): number | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw invalidInput(`Field ${field} must be an integer.`);
  }
  return value;
}

function readOutcome(body: JsonObject): MobileInspectionOutcome {
  const value = readString(body, 'outcome');
  if (value !== 'MATCHED' && value !== 'DISCREPANCY') {
    throw invalidInput('outcome must be MATCHED or DISCREPANCY.');
  }
  return value;
}

function readVideoContentType(body: JsonObject): 'video/mp4' | 'video/webm' {
  const value = readString(body, 'contentType');
  if (value !== 'video/mp4' && value !== 'video/webm') {
    throw invalidInput('contentType must be video/mp4 or video/webm.');
  }
  return value;
}

function readPhysicalLots(value: unknown): SubmitMobileCountLineInput['lots'] {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 50)
    throw invalidInput('lots must be an array with at most 50 entries.');
  return value.map((raw) => {
    if (!isRecord(raw))
      throw invalidInput('Each physical lot must be an object.');
    return {
      lotCode: readOptionalString(raw, 'lotCode'),
      receivedQty: readInteger(raw, 'receivedQty'),
      manufacturedOn: readOptionalString(raw, 'manufacturedOn'),
      expiresOn: readOptionalString(raw, 'expiresOn'),
    };
  });
}

function readCountLines(value: unknown): SubmitMobileCountLineInput[] {
  if (!Array.isArray(value)) {
    throw invalidInput('lines must be an array.');
  }
  const lines: SubmitMobileCountLineInput[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) {
      throw invalidInput('Each count line must be an object.');
    }
    lines.push({
      inboundLineId: readString(raw, 'inboundLineId'),
      actualReceivedQty: readInteger(raw, 'actualReceivedQty'),
      lotCode: readOptionalString(raw, 'lotCode'),
      manufacturedOn: readOptionalString(raw, 'manufacturedOn'),
      expiresOn: readOptionalString(raw, 'expiresOn'),
      lineNote: readOptionalString(raw, 'lineNote'),
      lots: readPhysicalLots(raw['lots']),
    });
  }
  return lines;
}

/**
 * C12 HTTP boundary for WAREHOUSE_STAFF receiving on iPhone.
 *
 * Static routes are declared before dynamic `:asnId`/`:evidenceId` siblings.
 * Auth lives here (api composition root) because `@orca/inventory` may not
 * depend on `@orca/iam`; the domain services stay transport-free.
 */
@ApiTags('mobile-inbound')
@ApiBearerAuth()
@RequireRoles('WAREHOUSE_STAFF')
@Controller('v1/warehouses/:warehouseId/mobile-inbound')
export class MobileInboundController {
  constructor(private readonly adapter: MobileInboundServiceAdapter) {}

  @Get('lookup')
  @ApiOperation({ summary: 'Scan an ASN code and return declared lines' })
  lookup(
    @CurrentUser() principal: AuthPrincipal,
    @Param('warehouseId') warehouseId: string,
    @Query('code') code?: string,
  ): Promise<MobileAsnLookupResponseDto> {
    return this.adapter.lookup(principal, warehouseId, code ?? '');
  }

  @Get('bins/lookup')
  @ApiOperation({ summary: 'Resolve a scanned bin QR to a storage location' })
  lookupBin(
    @CurrentUser() principal: AuthPrincipal,
    @Param('warehouseId') warehouseId: string,
    @Query('code') code?: string,
  ): Promise<MobileBinLookupResponseDto> {
    return this.adapter.lookupBin(principal, warehouseId, code ?? '');
  }

  @Post('asns/:asnId/evidence/presign')
  @HttpCode(200)
  @ApiOperation({ summary: 'Create a receipt-session video upload intent' })
  async presignEvidence(
    @CurrentUser() principal: AuthPrincipal,
    @Param('warehouseId') warehouseId: string,
    @Param('asnId') asnId: string,
    @Body() body: unknown,
  ): Promise<PresignMobileVideoResponseDto> {
    const input = this.parsePresign(body);
    return this.adapter.presignEvidence(principal, warehouseId, asnId, input);
  }

  @Post('asns/:asnId/evidence/:evidenceId/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Verify the uploader finished a session video' })
  confirmEvidence(
    @CurrentUser() principal: AuthPrincipal,
    @Param('warehouseId') warehouseId: string,
    @Param('asnId') asnId: string,
    @Param('evidenceId') evidenceId: string,
  ): Promise<ConfirmMobileVideoResponseDto> {
    return this.adapter.confirmEvidence(
      principal,
      warehouseId,
      asnId,
      evidenceId,
    );
  }

  @Get('asns/:asnId/evidence')
  @ApiOperation({ summary: 'List session evidence for an ASN' })
  listEvidence(
    @CurrentUser() principal: AuthPrincipal,
    @Param('warehouseId') warehouseId: string,
    @Param('asnId') asnId: string,
  ): Promise<readonly MobileVideoEvidenceSummaryDto[]> {
    return this.adapter.listEvidence(principal, warehouseId, asnId);
  }

  @Post('asns/:asnId/start-inspection')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Start (or idempotently resume) the receipt session',
  })
  async startInspection(
    @CurrentUser() principal: AuthPrincipal,
    @Param('warehouseId') warehouseId: string,
    @Param('asnId') asnId: string,
    @Body() body: unknown,
  ): Promise<MobileInspectionSessionDto> {
    if (!isRecord(body)) {
      throw invalidInput('Request body must be an object.');
    }
    const input = {
      operationKey: readString(body, 'operationKey'),
      expectedAsnVersion: readInteger(body, 'expectedAsnVersion'),
    };
    return this.adapter.startInspection(
      principal,
      warehouseId,
      asnId,
      input.expectedAsnVersion,
    );
  }

  @Post('asns/:asnId/submit-count')
  @HttpCode(200)
  @ApiOperation({ summary: 'Submit a multi-line physical count' })
  async submitCount(
    @CurrentUser() principal: AuthPrincipal,
    @Param('warehouseId') warehouseId: string,
    @Param('asnId') asnId: string,
    @Body() body: unknown,
  ): Promise<MobileCountSubmissionResultDto> {
    const input = this.parseSubmitCount(body);
    return this.adapter.submitCount(principal, warehouseId, asnId, input);
  }

  @Post('asns/:asnId/prepare-putaway')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Prepare putaway tasks for the selected receipt and return readiness',
  })
  @ApiOkEnvelope(MobilePutawayPreparationResponseDto)
  preparePutaway(
    @CurrentUser() principal: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Body() body?: unknown,
  ): Promise<MobilePutawayPreparationDto> {
    const input = body === undefined ? {} : body;
    if (
      !isRecord(input) ||
      Object.keys(input).some((key) => key !== 'retryFailed') ||
      ('retryFailed' in input && typeof input['retryFailed'] !== 'boolean')
    ) {
      throw invalidInput('retryFailed must be an optional boolean.');
    }
    return this.adapter.preparePutaway(
      principal,
      warehouseId,
      asnId,
      input['retryFailed'] === true,
    );
  }

  @Post('asns/:asnId/confirm-putaway')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm putaway to the scanned bin' })
  async confirmPutaway(
    @CurrentUser() principal: AuthPrincipal,
    @Param('warehouseId') warehouseId: string,
    @Param('asnId') asnId: string,
    @Body() body: unknown,
  ): Promise<MobilePutawayCompletionDto> {
    const input = this.parseConfirmPutaway(body);
    return this.adapter.confirmPutaway(principal, warehouseId, asnId, input);
  }

  private parsePresign(body: unknown): PresignMobileVideoDto {
    if (!isRecord(body)) {
      throw invalidInput('Request body must be an object.');
    }
    return {
      operationKey: readString(body, 'operationKey'),
      contentType: readVideoContentType(body),
      fileSizeBytes: readInteger(body, 'fileSizeBytes'),
      sha256: readString(body, 'sha256'),
      note: readOptionalString(body, 'note'),
      expectedRound: readOptionalInteger(body, 'expectedRound'),
    };
  }

  private parseSubmitCount(body: unknown): SubmitMobileCountDto {
    if (!isRecord(body)) {
      throw invalidInput('Request body must be an object.');
    }
    return {
      operationKey: readString(body, 'operationKey'),
      expectedReceiptVersion: readInteger(body, 'expectedReceiptVersion'),
      videoEvidenceId: readString(body, 'videoEvidenceId'),
      outcome: readOutcome(body),
      discrepancyNote: readOptionalString(body, 'discrepancyNote'),
      lines: readCountLines(body['lines']),
    };
  }

  private parseConfirmPutaway(body: unknown): ConfirmMobilePutawayDto {
    if (!isRecord(body)) {
      throw invalidInput('Request body must be an object.');
    }
    return {
      operationKey: readString(body, 'operationKey'),
      expectedReceiptVersion: readInteger(body, 'expectedReceiptVersion'),
      scannedBinCode: readString(body, 'scannedBinCode'),
    };
  }
}
