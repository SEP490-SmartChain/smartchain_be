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
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@smartchain/iam';
import {
  ReceiptStockDto,
  ReceiptStockQueryDto,
  ReceiptStockService,
} from '@smartchain/inventory';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import {
  ReceiptStockResponseDto,
  ReceiptStockStateDto,
} from './receipt-stock-response.dto';
@ApiTags('inbound')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Current assigned warehouse role is required')
@ApiErrorEnvelope(404, 'Record is outside this warehouse/ASN')
@Controller(
  'v1/warehouses/:warehouseId/asns/:asnId/receiving/records/:recordId/stock',
)
export class ReceiptStockController {
  constructor(private readonly stock: ReceiptStockService) {}
  @Get()
  @RequireRoles('WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER')
  @RequireOrcaAction('asn.read')
  @ApiOperation({
    summary:
      'SS-1072: Read physical stock recognition and receiving/quarantine locations',
  })
  @ApiOkEnvelope(ReceiptStockStateDto)
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asn: string,
    @Param('recordId', new ParseUUIDPipe({ version: '4' })) record: string,
    @Query() query: ReceiptStockQueryDto,
  ) {
    return this.stock.get(
      asn,
      record,
      orcaDatabaseContext(actor, 'asn.read', { warehouseId: warehouse }),
      query.binSearch,
    );
  }
  @Post()
  @HttpCode(200)
  @RequireOrcaAction('inventory.update')
  @ApiOperation({
    summary:
      'SS-1072: Staff recognizes Manager-reviewed actual goods through InventoryFacade.receive; no SELLABLE stock before putaway',
  })
  @ApiOkEnvelope(ReceiptStockResponseDto)
  @ApiErrorEnvelope(400, 'Invalid operation, receipt revision or bin IDs')
  @ApiErrorEnvelope(
    409,
    'Unapproved, stale, already received or incompatible location/capacity evidence',
  )
  post(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asn: string,
    @Param('recordId', new ParseUUIDPipe({ version: '4' })) record: string,
    @Body() input: ReceiptStockDto,
  ) {
    return this.stock.post(
      asn,
      record,
      input,
      orcaDatabaseContext(actor, 'inventory.update', {
        warehouseId: warehouse,
      }),
    );
  }
}
