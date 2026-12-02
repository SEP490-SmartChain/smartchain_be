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
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';

import {
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  WarehouseQueryScope,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  CancellationPutbackDto,
  CancellationPutbackService,
  CancellationPutbackPageView,
  CancellationPutbackEffectView,
} from '@orca/inventory';
import { ApiOkEnvelope } from '../common/openapi/api-envelope.decorator';

@ApiTags('Cancellation physical putback')
@ApiBearerAuth()
@Controller('v1/warehouse/putbacks')
@WarehouseQueryScope()
export class CancellationPutbackController {
  constructor(private readonly putback: CancellationPutbackService) {}
  @Get()
  @ApiOkEnvelope(CancellationPutbackPageView)
  @ApiQuery({ name: 'sellerId', required: false, type: String })
  @RequireRoles('WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER')
  @RequireOrcaAction('execution.read')
  @ApiOperation({
    summary:
      'UC-50: outstanding physical cancellation putback tasks, no financial fields',
  })
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Query('cursor', new ParseUUIDPipe({ version: '4', optional: true }))
    cursor?: string,
    @Query('sellerId', new ParseUUIDPipe({ version: '4', optional: true }))
    sellerId?: string,
  ) {
    return this.putback.list(
      orcaDatabaseContext(actor, 'execution.read', { warehouseId }),
      cursor,
      sellerId,
    );
  }
  @Post(':id/confirm')
  @ApiOkEnvelope(CancellationPutbackEffectView, { isArray: true })
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_STAFF')
  @RequireOrcaAction('inventory.update')
  @ApiOperation({
    summary:
      'UC-50: scan exact SKU/lot/bin/quantity, then restore original picked goods once; blocked goods require quarantine',
  })
  confirm(
    @CurrentUser() actor: AuthPrincipal,
    @Query('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: CancellationPutbackDto,
  ) {
    return this.putback.confirm(
      orcaDatabaseContext(actor, 'inventory.update', { warehouseId }),
      id,
      input,
    );
  }
}
