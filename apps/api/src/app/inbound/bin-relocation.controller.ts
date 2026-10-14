import {
  Body,
  Controller,
  Get,
  HttpCode,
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
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@smartchain/iam';
import {
  BinRelocationService,
  BinRelocationDto,
  PutawayQueryDto,
  RelocationBinQueryDto,
} from '@smartchain/inventory';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
class RelocationPositionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() version!: number;
  @ApiProperty() sku!: string;
  @ApiProperty() productName!: string;
  @ApiProperty() lotCode!: string;
  @ApiProperty({ format: 'uuid' }) fromBinId!: string;
  @ApiProperty() fromBinCode!: string;
  @ApiProperty({ enum: ['SELLABLE', 'QUARANTINE'] }) stockState!: string;
  @ApiProperty() availableQty!: number;
}
class RelocationPositionsDto {
  @ApiProperty({ type: [RelocationPositionDto] })
  items!: RelocationPositionDto[];
  @ApiProperty({ format: 'uuid', nullable: true }) nextCursor!: string | null;
}
class RelocationBinDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
}
class RelocationBinsDto {
  @ApiProperty({ type: [RelocationBinDto] }) bins!: RelocationBinDto[];
  @ApiProperty() moreBins!: boolean;
}
class RelocationResultDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) sourceStockId!: string;
  @ApiProperty({ format: 'uuid' }) toBinId!: string;
  @ApiProperty() qty!: number;
  @ApiProperty({ enum: ['SELLABLE', 'QUARANTINE'] }) stockState!: string;
  @ApiProperty() sourceVersion!: number;
}
@ApiTags('inbound')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Live assigned Manager or Staff is required')
@ApiErrorEnvelope(404, 'Source stock is outside this assigned warehouse')
@RequireRoles('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
@Controller('v1/warehouses/:warehouseId/putaway/relocation')
export class BinRelocationController {
  constructor(private readonly relocation: BinRelocationService) {}
  @Get()
  @RequireOrcaAction('putaway.read')
  @ApiOperation({
    summary:
      'UC-44: Read minimal mapped operational stock in the assigned warehouse; no finance or private ledger',
  })
  @ApiOkEnvelope(RelocationPositionsDto)
  positions(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
    @Query() query: PutawayQueryDto,
  ) {
    return this.relocation.positions(
      orcaDatabaseContext(actor, 'putaway.read', { warehouseId: warehouse }),
      query.cursor,
    );
  }
  @Get(':stockId/bins')
  @RequireOrcaAction('putaway.read')
  @ApiOperation({
    summary:
      'UC-44: Search active same-state bins belonging to the same Seller or unclaimed bins',
  })
  @ApiOkEnvelope(RelocationBinsDto)
  bins(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
    @Param('stockId', new ParseUUIDPipe({ version: '4' })) stock: string,
    @Query() query: RelocationBinQueryDto,
  ) {
    return this.relocation.destinations(
      stock,
      orcaDatabaseContext(actor, 'putaway.read', { warehouseId: warehouse }),
      query.search,
    );
  }
  @Post(':stockId')
  @HttpCode(200)
  @RequireOrcaAction('putaway.create')
  @ApiOperation({
    summary:
      'UC-44: Confirm scanned same-warehouse relocation with source version, unreserved quantity and immutable reason; preserve lot/Seller/state',
  })
  @ApiOkEnvelope(RelocationResultDto)
  @ApiErrorEnvelope(
    409,
    'Stale/blocked source, mismatched scans, wrong Seller, occupied/reserved capacity or repeated changed operation',
  )
  relocate(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
    @Param('stockId', new ParseUUIDPipe({ version: '4' })) stock: string,
    @Body() input: BinRelocationDto,
  ) {
    return this.relocation.relocate(
      stock,
      input,
      orcaDatabaseContext(actor, 'putaway.create', { warehouseId: warehouse }),
    );
  }
}
