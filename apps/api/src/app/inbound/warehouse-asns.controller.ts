import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AsnListQueryDto, AsnService } from '@smartchain/inventory';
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

@ApiTags('inbound')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Warehouse assignment is required')
@Controller('v1/warehouses/:warehouseId/asns')
export class WarehouseAsnsController {
  constructor(private readonly asns: AsnService) {}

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
