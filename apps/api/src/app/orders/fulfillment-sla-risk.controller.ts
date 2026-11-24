import {
  Body,
  Controller,
  Get,
  Header,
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
  WarehouseQueryScope,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  FulfillmentSlaRiskExplanationQueryDto,
  FulfillmentSlaRiskExplanationRequestDto,
  FulfillmentSlaRiskExplanationViewDto,
  FulfillmentSlaRiskQueryDto,
  FulfillmentSlaRiskService,
  FulfillmentSlaRiskViewDto,
} from '@orca/tracking';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

/**
 * UC-166 (Report 3 UC-156): read-only pre-deadline SLA breach risk projection
 * and grounded per-parcel explanation for the assigned Warehouse Manager.
 * Re-verifies live assignment and parcel/parent eligibility at request time;
 * never writes operational state or triggers dispatch/picking.
 */
@Controller('v1/warehouse-ops')
@WarehouseQueryScope()
@ApiTags('picking')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Live assigned Warehouse Manager role is required')
export class FulfillmentSlaRiskController {
  constructor(private readonly slaRisk: FulfillmentSlaRiskService) {}

  @Get('fulfillment-sla-risks')
  @Header('Cache-Control', 'private, no-store')
  @RequireRoles('WAREHOUSE_MANAGER')
  @RequireOrcaAction('execution.read')
  @ApiOperation({
    summary:
      'UC-166 (Report 3 UC-156): pre-deadline fulfillment SLA breach risks for an assigned warehouse',
  })
  @ApiOkEnvelope(FulfillmentSlaRiskViewDto)
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: FulfillmentSlaRiskQueryDto,
  ): Promise<FulfillmentSlaRiskViewDto> {
    return this.slaRisk.readRisks(
      orcaDatabaseContext(actor, 'execution.read', {
        warehouseId: query.warehouseId,
      }),
      query,
    );
  }

  @Post('fulfillment-sla-risks/:fulfillmentOrderId/explanation')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @RequireRoles('WAREHOUSE_MANAGER')
  @RequireOrcaAction('execution.read')
  @ApiOperation({
    summary:
      'UC-166: grounded per-parcel explanation synthesizing verified scoring facts with approved action',
  })
  @ApiOkEnvelope(FulfillmentSlaRiskExplanationViewDto)
  explain(
    @CurrentUser() actor: AuthPrincipal,
    @Param('fulfillmentOrderId', new ParseUUIDPipe({ version: '4' }))
    fulfillmentOrderId: string,
    @Query() query: FulfillmentSlaRiskExplanationQueryDto,
    @Body() body: FulfillmentSlaRiskExplanationRequestDto,
  ): Promise<FulfillmentSlaRiskExplanationViewDto> {
    return this.slaRisk.explainRisk(
      orcaDatabaseContext(actor, 'execution.read', {
        warehouseId: query.warehouseId,
      }),
      fulfillmentOrderId,
      query,
      body,
    );
  }
}
