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
  AsnArrivalService,
  AsnListQueryDto,
  AsnService,
  AsnVersionDto,
  ReceiptCountDto,
  ReceiptCountService,
} from '@orca/inventory';
import {
  CurrentUser,
  RequireOrcaAction,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
  ApiErrorEnvelope,
} from '../common/openapi/api-envelope.decorator';
import {
  WarehouseAsnResponseDto,
  warehouseAsn,
} from './warehouse-asn-response.dto';
import {
  ReceiptCountResponseDto,
  ReceivingStateResponseDto,
} from './receiving-response.dto';

class AsnArrivalResponseDto {
  @ApiProperty({ format: 'uuid' }) asnId!: string;
  @ApiProperty() asnCode!: string;
  @ApiProperty({ format: 'uuid' }) warehouseId!: string;
  @ApiProperty({ format: 'uuid' }) receiptId!: string;
  @ApiProperty({ format: 'date-time' }) arrivedAt!: Date;
  @ApiProperty() version!: number;
}

@ApiTags('inbound')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Warehouse assignment is required')
@Controller('v1/warehouses/:warehouseId/asns')
export class WarehouseAsnsController {
  constructor(
    private readonly asns: AsnService,
    private readonly arrivals: AsnArrivalService,
    private readonly counts: ReceiptCountService,
  ) {}

  @Get(':id/receiving')
  @RequireOrcaAction('asn.read')
  @ApiOperation({
    summary:
      'UC-38: Read seller-declared quantities, carton count and observed counts in an assigned warehouse',
  })
  @ApiOkEnvelope(ReceivingStateResponseDto)
  @ApiErrorEnvelope(404, 'No arrived receipt in the selected warehouse')
  receiving(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query('policyContract') policyContract?: string,
  ) {
    const context = orcaDatabaseContext(actor, 'asn.read', { warehouseId });
    return policyContract === '2'
      ? this.counts.get(id, context, true)
      : this.counts.get(id, context);
  }

  @Post(':id/receiving/counts')
  @HttpCode(200)
  @RequireOrcaAction('asn_count.create')
  @ApiOperation({
    summary:
      'UC-38: Assigned Staff records one initial physical line count; replaying the same operation returns its committed evidence',
  })
  @ApiOkEnvelope(ReceiptCountResponseDto)
  @ApiErrorEnvelope(400, 'Invalid quantities, lot breakdown or calendar dates')
  @ApiErrorEnvelope(404, 'ASN or line is not visible in the selected warehouse')
  @ApiErrorEnvelope(
    409,
    'Stale receipt, incompatible state, duplicate count or lot provenance conflict',
  )
  recordCount(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: ReceiptCountDto,
  ) {
    return this.counts.record(
      id,
      input,
      orcaDatabaseContext(actor, 'asn_count.create', { warehouseId }),
    );
  }

  @Post(':id/arrival')
  @HttpCode(200)
  @RequireOrcaAction('asn_arrival.create')
  @ApiOperation({
    summary:
      'UC-37: Staff checks in a submitted ASN and opens one receiving task; repeated scans return the existing arrival',
  })
  @ApiOkEnvelope(AsnArrivalResponseDto)
  @ApiErrorEnvelope(
    404,
    'ASN is not visible in the selected assigned warehouse',
  )
  @ApiErrorEnvelope(409, 'ASN cancelled, incompatible state or stale version')
  checkIn(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: AsnVersionDto,
  ) {
    return this.arrivals.checkIn(
      id,
      input.version,
      orcaDatabaseContext(actor, 'asn_arrival.create', { warehouseId }),
    );
  }

  @Get()
  @RequireOrcaAction('asn.read')
  @ApiOperation({
    summary: 'Read submitted inbound notices in the assigned warehouse',
  })
  @ApiPaginatedEnvelope(WarehouseAsnResponseDto)
  async list(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Query() query: AsnListQueryDto,
  ) {
    const page = await this.asns.list(
      { ...query, warehouseId },
      orcaDatabaseContext(actor, 'asn.read', { warehouseId }),
    );
    return { ...page, items: page.items.map(warehouseAsn) };
  }

  @Get(':id')
  @RequireOrcaAction('asn.read')
  @ApiOperation({
    summary:
      'Read inbound lines and actual receiving results in an assigned warehouse',
  })
  @ApiOkEnvelope(WarehouseAsnResponseDto)
  async get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return warehouseAsn(
      await this.asns.get(
        id,
        orcaDatabaseContext(actor, 'asn.read', { warehouseId }),
      ),
    );
  }
}
