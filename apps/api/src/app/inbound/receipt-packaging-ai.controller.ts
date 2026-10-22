import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiTags,
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
} from '@nestjs/swagger';

import {
  CurrentUser,
  RequireOrcaAction,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  ReceiptPackagingAiService,
  ReceiptPackagingRequestDto,
  ReceiptPackagingAcceptDto,
} from '@orca/inventory';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

class PackagingAcceptedDto {
  @ApiProperty({ nullable: true, type: String }) lotCode!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date' })
  manufacturedOn!: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'date' }) expiresOn!:
    | string
    | null;
  @ApiProperty() requiresQuarantine!: boolean;
}
class PackagingSuggestionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) receiptId!: string;
  @ApiProperty({ format: 'uuid' }) inboundLineId!: string;
  @ApiProperty({ format: 'uuid' }) evidenceId!: string;
  @ApiProperty() receiptVersion!: number;
  @ApiProperty() receivingRound!: number;
  @ApiProperty({ enum: ['RUNNING', 'READY', 'FALLBACK', 'ACCEPTED'] })
  state!: string;
  @ApiProperty({ nullable: true, type: String }) model!: string | null;
  @ApiProperty({ nullable: true, type: Number, minimum: 0, maximum: 1 })
  confidence!: number | null;
  @ApiProperty({ nullable: true, type: String, maxLength: 100 }) lotText!:
    | string
    | null;
  @ApiProperty({ nullable: true, type: String, maxLength: 100 }) expiryText!:
    | string
    | null;
  @ApiProperty({
    nullable: true,
    type: String,
    enum: ['DISABLED', 'QUOTA_EXCEEDED', 'UNAVAILABLE'],
  })
  reason!: string | null;
  @ApiProperty({ nullable: true, type: PackagingAcceptedDto })
  accepted!: PackagingAcceptedDto | null;
}
class PackagingRequestResponseDto {
  @ApiProperty({ enum: ['SUGGESTION', 'DISABLED'] }) outcome!: string;
  @ApiPropertyOptional({ type: PackagingSuggestionDto })
  suggestion?: PackagingSuggestionDto;
  @ApiPropertyOptional({ enum: [true] }) manualEntryAvailable?: true;
}
class PackagingImageDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
}
class PackagingAvailabilityDto {
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ type: [PackagingImageDto] }) images!: PackagingImageDto[];
}

@ApiTags('inbound')
@ApiBearerAuth()
@ApiExtraModels(
  PackagingAcceptedDto,
  PackagingSuggestionDto,
  PackagingRequestResponseDto,
)
@ApiErrorEnvelope(
  400,
  'Invalid input; raw scope, model, prompt, dates or URLs are rejected',
)
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Current assigned Warehouse Staff only')
@ApiErrorEnvelope(404, 'Receipt, image or own suggestion not visible')
@ApiErrorEnvelope(
  409,
  'Changed receipt/round, already counted line, reused payload or immutable decision',
)
@Controller(
  'v1/warehouses/:warehouseId/asns/:asnId/receiving/packaging-suggestions',
)
export class ReceiptPackagingAiController {
  constructor(private readonly ai: ReceiptPackagingAiService) {}
  @Get('availability')
  @RequireOrcaAction('receipt_ai.read')
  @ApiOperation({
    summary:
      'UC-158: optional assistance availability; manual receiving remains separate',
  })
  @ApiOkEnvelope(PackagingAvailabilityDto)
  availability(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
  ) {
    return this.ai.availability(
      asnId,
      orcaDatabaseContext(actor, 'receipt_ai.read', { warehouseId }),
    );
  }
  @Post()
  @HttpCode(200)
  @RequireOrcaAction('receipt_ai.create')
  @ApiOperation({
    summary:
      'UC-158: request a pending packaging suggestion once per operation',
    description:
      'Only own verified receipt-session photo. Disabled/quota/provider failures retain manual entry. RUNNING means outcome not resolved; GET the same operation rather than starting a new one automatically. This request never saves physical counts, QC or stock.',
  })
  @ApiOkEnvelope(PackagingRequestResponseDto)
  request(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Body() input: ReceiptPackagingRequestDto,
  ) {
    return this.ai.request(
      asnId,
      input,
      orcaDatabaseContext(actor, 'receipt_ai.create', { warehouseId }),
    );
  }
  @Get(':id')
  @RequireOrcaAction('receipt_ai.read')
  @ApiOperation({
    summary:
      'UC-158: read the same own operation under current receipt version and live scope',
  })
  @ApiOkEnvelope(PackagingSuggestionDto)
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.ai.get(
      asnId,
      id,
      orcaDatabaseContext(actor, 'receipt_ai.read', { warehouseId }),
    );
  }
  @Post(':id/accept')
  @HttpCode(200)
  @RequireOrcaAction('receipt_ai.update')
  @ApiOperation({
    summary:
      'UC-158: explicitly accept verified lot/date input for an unsaved form row',
    description:
      'Validates current SKU shelf-life rules and preserves model/image evidence. Does not apply stock/QC/counts. Save physical quantities through the ordinary count command afterwards. Retry must retain the same confirmed values.',
  })
  @ApiOkEnvelope(PackagingSuggestionDto)
  accept(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: ReceiptPackagingAcceptDto,
  ) {
    return this.ai.accept(
      asnId,
      id,
      input,
      orcaDatabaseContext(actor, 'receipt_ai.update', { warehouseId }),
    );
  }
}
