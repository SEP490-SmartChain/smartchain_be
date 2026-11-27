import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';

import {
  AsnListQueryDto,
  AsnVersionDto,
  AsnService,
  CreateAsnDto,
  CancelAsnDto,
  type AsnLineSummary,
  type AsnPage,
  type AsnSubmitCheck,
  type AsnSummary,
  type AsnWarehouseStorageCapacity,
  UpdateAsnDto,
  AllocationSuggestionService,
  AllocationSuggestionQueryDto,
  AllocationSuggestionResponseDto,
} from '@orca/inventory';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';

import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

class AsnLineResponseDto implements AsnLineSummary {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() lineNo!: number;
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() declaredQty!: number;
  @ApiProperty() receivedQty!: number;
  @ApiProperty() acceptedQty!: number;
  @ApiProperty() quarantinedQty!: number;
  @ApiProperty() rejectedQty!: number;
  @ApiProperty({ nullable: true }) declaredLotCode!: string | null;
  @ApiProperty({ nullable: true, format: 'date' })
  declaredExpiryOn!: Date | null;
}

export class AsnResponseDto implements AsnSummary {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) tenantId!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() asnCode!: string;
  @ApiProperty({ nullable: true }) externalReference!: string | null;
  @ApiProperty() status!: AsnSummary['status'];
  @ApiProperty({ nullable: true, format: 'date-time' })
  expectedArrivalAt!: Date | null;
  @ApiProperty({ nullable: true, format: 'date-time' }) arrivedAt!: Date | null;
  @ApiProperty({ nullable: true, format: 'date-time' })
  submittedAt!: Date | null;
  @ApiProperty({ type: [String] }) cartonLabelRefs!: string[];
  @ApiProperty() cartonCount!: number;
  @ApiProperty({ nullable: true }) cancellationReason!: string | null;
  @ApiProperty({ nullable: true, format: 'date-time' })
  cancelledAt!: Date | null;
  @ApiProperty({ type: [String] }) receiptIds!: string[];
  @ApiProperty({ type: [String] }) discrepancyIds!: string[];
  @ApiProperty({ format: 'uuid' }) createdByUserId!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ format: 'date-time' }) updatedAt!: Date;
  @ApiProperty({ type: [AsnLineResponseDto] }) lines!: AsnLineSummary[];
}

class AsnSkuOptionResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() sku!: string;
  @ApiProperty() name!: string;
  @ApiProperty() trackLot!: boolean;
  @ApiProperty() trackExpiry!: boolean;
}

class AsnWarehouseOptionResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
}

class AsnWarehouseStorageCapacityResponseDto
  implements AsnWarehouseStorageCapacity
{
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Unoccupied and unreserved storage volume in cubic metres, or null if unknown',
  })
  availableVolumeM3!: string | null;
}

class AsnSubmitCheckResponseDto implements AsnSubmitCheck {
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty() warehouseAllowance!: number;
  @ApiProperty() occupiedWarehouseCount!: number;
  @ApiProperty() projectedWarehouseCount!: number;
  @ApiProperty({ type: String, nullable: true }) declaredVolumeM3!:
    | string
    | null;
  @ApiProperty({ type: String, nullable: true }) availableVolumeM3!:
    | string
    | null;
  @ApiProperty({ type: Boolean, nullable: true }) volumeFits!: boolean | null;
}

@ApiTags('inbound')
@ApiBearerAuth()
@ApiErrorEnvelope(401, 'Authentication is required')
@ApiErrorEnvelope(403, 'ASN access is outside the authenticated scope')
@RequireRoles('SELLER_OWNER', 'SELLER_STAFF')
@Controller('v1/asns')
export class AsnController {
  constructor(
    private readonly asns: AsnService,
    private readonly allocationSuggestions: AllocationSuggestionService,
  ) {}

  @Get('allocation-suggestion')
  @RequireOrcaAction('asn.create')
  @ApiOperation({
    summary:
      'Recommend warehouse inbound quantities by 30-day regional sales share and shelf-life cap (BR-55, UC-145)',
  })
  @ApiOkEnvelope(AllocationSuggestionResponseDto)
  allocationSuggestion(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: AllocationSuggestionQueryDto,
  ) {
    const tenantId = actor.tenantId;
    const context = orcaDatabaseContext(actor, 'inventory.read');
    return this.allocationSuggestions.getSuggestion(
      {
        tenantId: tenantId ?? '',
        productId: query.productId,
        totalQuantity: query.totalQuantity,
        declaredExpiryOn: query.declaredExpiryOn,
      },
      context,
    );
  }

  @Get('sku-options')
  @RequireOrcaAction('asn.create')
  @ApiOperation({
    summary: 'List active own-seller SKU identifiers for ASN intake',
  })
  @ApiPaginatedEnvelope(AsnSkuOptionResponseDto)
  skuOptions(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: AsnListQueryDto,
  ) {
    return this.asns.skuOptions(
      query,
      orcaDatabaseContext(actor, 'asn.create'),
    );
  }

  @Get('warehouse-options')
  @Header('Cache-Control', 'private, no-store')
  @RequireOrcaAction('asn.create')
  @ApiOperation({
    summary:
      'List active selected ORCA warehouses permitted for seller ASN intake',
  })
  @ApiPaginatedEnvelope(AsnWarehouseOptionResponseDto)
  warehouseOptions(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: AsnListQueryDto,
  ) {
    return this.asns.warehouseOptions(
      query,
      orcaDatabaseContext(actor, 'asn.create'),
    );
  }

  @Get('warehouses/:warehouseId/storage-capacity')
  @Header('Cache-Control', 'private, no-store')
  @RequireOrcaAction('asn.create')
  @ApiOperation({
    summary: 'Read available storage volume for an active ASN destination',
  })
  @ApiOkEnvelope(AsnWarehouseStorageCapacityResponseDto)
  @ApiErrorEnvelope(404, 'Active ASN destination not found')
  warehouseStorageCapacity(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
  ): Promise<AsnWarehouseStorageCapacity> {
    return this.asns.warehouseStorageCapacity(
      warehouseId,
      orcaDatabaseContext(actor, 'asn.create', { warehouseId }),
    );
  }

  @Get()
  @RequireOrcaAction('asn.read')
  @ApiOperation({
    summary: 'List seller advance shipping notices (UC-31, UC-35)',
  })
  @ApiPaginatedEnvelope(AsnResponseDto, 'Scoped ASN list')
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: AsnListQueryDto,
  ): Promise<AsnPage> {
    return this.asns.list(
      query,
      orcaDatabaseContext(actor, 'asn.read', {
        warehouseId: query.warehouseId,
      }),
    );
  }

  @Post()
  @RequireOrcaAction('asn.create')
  @ApiOperation({
    summary: 'Create a draft ASN with declared SKU lines (UC-31)',
  })
  @ApiCreatedEnvelope(AsnResponseDto, 'Draft ASN created')
  @ApiErrorEnvelope(409, 'Duplicate or invalid ASN state')
  create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() dto: CreateAsnDto,
  ): Promise<AsnSummary> {
    return this.asns.create(
      dto,
      orcaDatabaseContext(actor, 'asn.create', {
        warehouseId: dto.warehouseId,
      }),
    );
  }

  @Get(':id/submit-check')
  @Header('Cache-Control', 'private, no-store')
  @RequireOrcaAction('asn.create')
  @ApiOperation({
    summary:
      'Compare draft ASN volume and current service plan warehouse usage',
  })
  @ApiOkEnvelope(AsnSubmitCheckResponseDto)
  @ApiErrorEnvelope(409, 'Current plan warehouse allowance unavailable')
  submitCheck(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<AsnSubmitCheck> {
    return this.asns.submitCheck(id, orcaDatabaseContext(actor, 'asn.create'));
  }

  @Get(':id')
  @RequireOrcaAction('asn.read')
  @ApiOperation({
    summary: 'Read an ASN and its declared lines (UC-32, UC-35)',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkEnvelope(AsnResponseDto)
  @ApiErrorEnvelope(404, 'ASN was not found')
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<AsnSummary> {
    return this.asns.get(id, orcaDatabaseContext(actor, 'asn.read'));
  }

  @Patch(':id')
  @RequireOrcaAction('asn.update')
  @ApiOperation({
    summary: 'Edit a draft ASN using optimistic concurrency (UC-32)',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkEnvelope(AsnResponseDto)
  @ApiErrorEnvelope(404, 'ASN was not found')
  @ApiErrorEnvelope(409, 'ASN is no longer editable or version changed')
  update(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateAsnDto,
  ): Promise<AsnSummary> {
    return this.asns.update(id, dto, orcaDatabaseContext(actor, 'asn.update'));
  }

  @Post(':id/submit')
  @RequireOrcaAction('asn.update')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Submit a draft ASN and generate carton label references (UC-34)',
  })
  @ApiOkEnvelope(AsnResponseDto)
  @ApiErrorEnvelope(
    409,
    'ASN state/version conflict or service plan warehouse quota prevents submission',
  )
  submit(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: AsnVersionDto,
  ): Promise<AsnSummary> {
    orcaDatabaseContext(actor, 'asn.create');
    return this.asns.submit(
      id,
      dto.version,
      orcaDatabaseContext(actor, 'asn.update'),
    );
  }

  @Post(':id/cancel')
  @RequireOrcaAction('asn.delete')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel a draft or submitted ASN (UC-33)' })
  @ApiOkEnvelope(AsnResponseDto)
  @ApiErrorEnvelope(409, 'ASN cannot be cancelled or version changed')
  cancel(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: CancelAsnDto,
  ): Promise<AsnSummary> {
    return this.asns.cancel(id, dto, orcaDatabaseContext(actor, 'asn.update'));
  }
}
