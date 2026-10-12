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
  ReceiptDiscrepancyDto,
  ReceiptDiscrepancyService,
} from '@smartchain/inventory';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import {
  ReceiptDiscrepancyResponseDto,
  ReceiptDiscrepancyStateDto,
} from './receipt-discrepancy-response.dto';
@ApiTags('inbound')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Current Staff/Manager assignment is required')
@ApiErrorEnvelope(
  404,
  'Receipt or counted line is outside the assigned warehouse',
)
@Controller('v1/warehouses/:warehouseId/asns/:asnId/receiving/discrepancies')
export class ReceiptDiscrepancyController {
  constructor(private readonly discrepancies: ReceiptDiscrepancyService) {}
  @Get()
  @RequireOrcaAction('asn_discrepancy.read')
  @ApiOperation({
    summary:
      'UC-40: Compare declarations with completed physical count/QC and read discrepancy reports; no financial fields',
  })
  @ApiOkEnvelope(ReceiptDiscrepancyStateDto)
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
  ) {
    return this.discrepancies.get(
      asnId,
      orcaDatabaseContext(actor, 'asn_discrepancy.read', { warehouseId }),
    );
  }
  @Post()
  @HttpCode(200)
  @RequireOrcaAction('asn_discrepancy.create')
  @ApiOperation({
    summary:
      'UC-40: Staff reports one physical discrepancy for Manager review; server derives quantity and verified photos, preserves count/QC and creates no stock',
  })
  @ApiOkEnvelope(ReceiptDiscrepancyResponseDto)
  @ApiErrorEnvelope(
    400,
    'Invalid reason/type or no corresponding physical variance',
  )
  @ApiErrorEnvelope(
    409,
    'Incomplete count/QC, stale receipt, duplicate physical source or changed retry payload',
  )
  report(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('asnId', new ParseUUIDPipe({ version: '4' })) asnId: string,
    @Body() input: ReceiptDiscrepancyDto,
  ) {
    return this.discrepancies.report(
      asnId,
      input,
      orcaDatabaseContext(actor, 'asn_discrepancy.create', { warehouseId }),
    );
  }
}
