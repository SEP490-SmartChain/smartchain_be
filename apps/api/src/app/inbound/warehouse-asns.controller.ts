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
} from '@smartchain/inventory';
import {
  CurrentUser,
  RequireOrcaAction,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@smartchain/iam';
import {
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
  ApiErrorEnvelope,
} from '../common/openapi/api-envelope.decorator';
import { AsnResponseDto } from './asn.controller';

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
  ) {}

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
  @ApiPaginatedEnvelope(AsnResponseDto)
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Query() query: AsnListQueryDto,
  ) {
    return this.asns.list(
      { ...query, warehouseId },
      orcaDatabaseContext(actor, 'asn.read', { warehouseId }),
    );
  }

  @Get(':id')
  @RequireOrcaAction('asn.read')
  @ApiOperation({
    summary:
      'Read inbound lines and actual receiving results in an assigned warehouse',
  })
  @ApiOkEnvelope(AsnResponseDto)
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.asns.get(
      id,
      orcaDatabaseContext(actor, 'asn.read', { warehouseId }),
    );
  }
}
