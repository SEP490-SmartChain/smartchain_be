import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CurrentUser,
  RequireOrcaAction,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@smartchain/iam';
import {
  ReceiptInspectionDto,
  ReceiptInspectionService,
} from '@smartchain/inventory';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import {
  ReceiptInspectionResponseDto,
  ReceiptInspectionStateDto,
} from './receipt-inspection-response.dto';
@ApiTags('inbound')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Current Staff/Manager warehouse assignment is required')
@ApiErrorEnvelope(404, 'Counted lot is not visible in this ASN and warehouse')
@Controller(
  'v1/warehouses/:warehouseId/asns/:asnId/receiving/records/:recordId/inspections',
)
export class ReceiptInspectionController {
  constructor(private readonly inspections: ReceiptInspectionService) {}
  @Get()
  @RequireOrcaAction('asn_qc.read')
  @ApiOperation({
    summary:
      'UC-39: Read scoped inspection history without seller declarations or private storage keys',
  })
  @ApiOkEnvelope(ReceiptInspectionStateDto)
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Param('recordId', new ParseUUIDPipe({ version: '4' })) recordId: string,
  ) {
    return this.inspections.get(
      asnId,
      recordId,
      orcaDatabaseContext(actor, 'asn_qc.read', { warehouseId }),
    );
  }
  @Post()
  @HttpCode(200)
  @RequireOrcaAction('asn_qc.create')
  @ApiOperation({
    summary:
      'UC-39: Staff submits immutable QC partition and verified receipt photos for Manager review; no stock effect',
  })
  @ApiOkEnvelope(ReceiptInspectionResponseDto)
  @ApiErrorEnvelope(
    400,
    'Invalid quantities, ineligible acceptance or unverified/foreign photos',
  )
  @ApiErrorEnvelope(
    409,
    'Stale receipt, closed record, pending inspection or changed operation payload',
  )
  propose(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Param('recordId', new ParseUUIDPipe({ version: '4' })) recordId: string,
    @Body() input: ReceiptInspectionDto,
  ) {
    return this.inspections.propose(
      asnId,
      recordId,
      input,
      orcaDatabaseContext(actor, 'asn_qc.create', { warehouseId }),
    );
  }
}
