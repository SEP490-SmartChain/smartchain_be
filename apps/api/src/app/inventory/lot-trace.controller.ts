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
} from '@orca/iam';
import {
  LotTraceService,
  LotRecallService,
  RecallLotDto,
  RecallNotifyDto,
  WorkflowListQueryDto,
} from '@orca/inventory';
import { ApiOkEnvelope } from '../common/openapi/api-envelope.decorator';
class TracePageDto {
  @ApiProperty({ type: [Object] }) items!: object[];
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
class RecallResultDto {
  @ApiProperty() id!: string;
  @ApiProperty() version!: number;
  @ApiProperty() status!: string;
  @ApiProperty() releasedQty!: number;
  @ApiProperty() reallocatedQty!: number;
  @ApiProperty() recoveryCount!: number;
}
class RecallNoticeResultDto {
  @ApiProperty() queued!: number;
  @ApiProperty() examined!: number;
  @ApiProperty({ type: String, nullable: true }) nextCursor!: string | null;
}
@ApiTags('lot trace and recall')
@ApiBearerAuth()
@Controller('v1/warehouses/:warehouseId/trace')
export class LotTraceController {
  constructor(
    private readonly service: LotTraceService,
    private readonly recallService: LotRecallService,
  ) {}
  @Get('lots/:id')
  @RequireOrcaAction('trace.read')
  @RequireRoles('OPS_DISPATCHER')
  @ApiOperation({
    summary:
      'Forward lot trace from original provenance, picks and outbound shipments',
  })
  @ApiOkEnvelope(TracePageDto)
  forward(
    @CurrentUser() a: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query() q: WorkflowListQueryDto,
  ) {
    return this.service.trace(
      'lot',
      id,
      orcaDatabaseContext(a, 'trace.read', { warehouseId: wh }),
      q.cursor,
    );
  }
  @Get('parcels/:id')
  @RequireOrcaAction('trace.read')
  @RequireRoles('OPS_DISPATCHER', 'WAREHOUSE_MANAGER')
  @ApiOperation({
    summary:
      'Reverse trace of a parcel to its original lot, bin, picker and pick time',
  })
  @ApiOkEnvelope(TracePageDto)
  backward(
    @CurrentUser() a: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query() q: WorkflowListQueryDto,
  ) {
    return this.service.trace(
      'parcel',
      id,
      orcaDatabaseContext(a, 'trace.read', { warehouseId: wh }),
      q.cursor,
    );
  }
  @Get('lots/:id/affected')
  @RequireOrcaAction('trace.read')
  @RequireRoles('OPS_DISPATCHER')
  @ApiOperation({
    summary:
      'Audited paginated affected delivered recipients; masked contact projection',
  })
  @ApiOkEnvelope(TracePageDto)
  affected(
    @CurrentUser() a: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query() q: WorkflowListQueryDto,
  ) {
    return this.service.affected(
      id,
      orcaDatabaseContext(a, 'trace.read', { warehouseId: wh }),
      q.cursor,
    );
  }
  @Post('lots/:id/recall')
  @HttpCode(200)
  @RequireOrcaAction('recall.update')
  @RequireRoles('OPS_DISPATCHER')
  @ApiOperation({
    summary:
      'Block lot, release unpicked holds and replace eligible same-warehouse stock; shortage/picked goods create recovery exceptions',
  })
  @ApiOkEnvelope(RecallResultDto)
  recall(
    @CurrentUser() a: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: RecallLotDto,
  ) {
    return this.recallService.recall(
      id,
      body,
      orcaDatabaseContext(a, 'recall.update', { warehouseId: wh }),
    );
  }
  @Post('lots/:id/notifications')
  @HttpCode(200)
  @RequireOrcaAction('recall.update')
  @RequireRoles('OPS_DISPATCHER')
  @ApiOperation({
    summary:
      'Queue one signed seller-channel customer notice per affected delivered parcel, in a bounded page',
  })
  @ApiOkEnvelope(RecallNoticeResultDto)
  notify(
    @CurrentUser() a: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: RecallNotifyDto,
  ) {
    return this.service.notify(
      id,
      body,
      orcaDatabaseContext(a, 'recall.update', { warehouseId: wh }),
    );
  }
}
