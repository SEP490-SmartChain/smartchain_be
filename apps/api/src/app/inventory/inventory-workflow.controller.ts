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
  PlatformStaffService,
  CurrentUser,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  CountAssignmentDto,
  CountObservationDto,
  CountPlanDto,
  DispositionConfirmDto,
  DispositionRequestDto,
  InventoryWorkflowService,
  PutbackConfirmDto,
  PutbackRequestDto,
  PutbackRetargetDto,
  WorkflowCommandDto,
  WorkflowEvidenceDto,
  WorkflowListQueryDto,
  WorkflowReviewDto,
} from '@orca/inventory';
import type { OrcaDatabaseAction } from '@orca/db';
import {
  CountOptionsResponse,
  WorkflowCountPageDto,
  WorkflowCountPlanResultDto,
  WorkflowDisposalPageDto,
  WorkflowPutbackPageDto,
  WorkflowPutbackOptionsDto,
  WorkflowResultDto,
} from './inventory-workflow-response.dto';
import {
  ApiCreatedEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
class EvidenceUpload {
  @ApiProperty() method!: string;
  @ApiProperty() uploadUrl!: string;
  @ApiProperty() expiresInSeconds!: number;
  @ApiProperty({ type: Object }) headers!: object;
}
class EvidenceDownload {
  @ApiProperty() downloadUrl!: string;
  @ApiProperty() expiresInSeconds!: number;
}
@ApiTags('inventory workflows')
@ApiBearerAuth()
@Controller('v1/warehouses/:warehouseId/inventory-workflows')
export class InventoryWorkflowController {
  constructor(
    private readonly workflows: InventoryWorkflowService,
    private readonly staff: PlatformStaffService,
  ) {}
  private context(
    actor: AuthPrincipal,
    action: OrcaDatabaseAction,
    warehouseId: string,
  ) {
    return orcaDatabaseContext(actor, action, { warehouseId });
  }
  @Get('counts')
  @RequireOrcaAction('count_internal.read')
  @ApiOperation({
    summary:
      'Assigned blind counts; Manager alone receives expected quantities',
  })
  @ApiOkEnvelope(WorkflowCountPageDto)
  counts(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Query() q: WorkflowListQueryDto,
  ) {
    return this.workflows.counts(
      this.context(actor, 'count_internal.read', wh),
      q.cursor,
    );
  }
  @Post('counts/:id/evidence')
  @HttpCode(200)
  @RequireOrcaAction('count_internal.update')
  @RequireRoles('WAREHOUSE_STAFF')
  @ApiOperation({
    summary: 'Sign private checksum-bound image for an assigned count line',
  })
  @ApiOkEnvelope(EvidenceUpload)
  countEvidence(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query('lineId', new ParseUUIDPipe({ version: '4' })) line: string,
    @Body() body: WorkflowEvidenceDto,
  ) {
    return this.workflows.countEvidence(
      id,
      line,
      body,
      this.context(actor, 'count_internal.update', wh),
    );
  }
  @Post('counts/:id/observation')
  @HttpCode(200)
  @RequireOrcaAction('count_internal.update')
  @RequireRoles('WAREHOUSE_STAFF')
  @ApiOperation({
    summary:
      'Submit immutable physical observation and verified private evidence',
  })
  @ApiOkEnvelope(WorkflowResultDto)
  observe(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: CountObservationDto,
  ) {
    return this.workflows.observe(
      id,
      body,
      this.context(actor, 'count_internal.update', wh),
    );
  }
  @Post('counts/:id/review')
  @HttpCode(200)
  @RequireOrcaAction('count_internal.update')
  @RequireRoles('WAREHOUSE_MANAGER')
  @ApiOperation({
    summary: 'Approve or reject submitted count; never edit observations',
  })
  @ApiOkEnvelope(WorkflowResultDto)
  reviewCount(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: WorkflowReviewDto,
  ) {
    return this.workflows.reviewCount(
      id,
      body,
      this.context(actor, 'count_internal.update', wh),
    );
  }
  @Post('counts/:id/resnapshot')
  @HttpCode(200)
  @RequireOrcaAction('count_internal.update')
  @RequireRoles('WAREHOUSE_MANAGER')
  @ApiOperation({
    summary:
      'Archive stale/rejected observations and take a fresh stock snapshot',
  })
  @ApiOkEnvelope(WorkflowResultDto)
  resnapshot(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: WorkflowReviewDto,
  ) {
    return this.workflows.resnapshot(
      id,
      body,
      this.context(actor, 'count_internal.update', wh),
    );
  }
  @Post('counts/:id/post')
  @HttpCode(200)
  @RequireOrcaAction('count_adjustment.create')
  @RequireRoles('WAREHOUSE_MANAGER')
  @ApiOperation({
    summary:
      'Atomically post an approved count exactly once (UC-59 Manager authority)',
  })
  @ApiOkEnvelope(WorkflowResultDto)
  postCount(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: WorkflowCommandDto,
  ) {
    return this.workflows.postCount(
      id,
      body,
      this.context(actor, 'count_adjustment.create', wh),
    );
  }
  @Get('counts/options')
  @RequireOrcaAction('count_internal.create')
  @RequireRoles('WAREHOUSE_MANAGER')
  @ApiOperation({
    summary: 'Bounded bins, SKU and Staff options for a new count plan',
  })
  @ApiOkEnvelope(CountOptionsResponse)
  countOptions(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
  ) {
    return this.workflows.countOptions(
      this.context(actor, 'count_internal.create', wh),
    );
  }
  @Post('counts')
  @RequireOrcaAction('count_internal.create')
  @RequireRoles('WAREHOUSE_MANAGER')
  @ApiOperation({
    summary:
      'Create a cycle-count plan; the server derives the snapshot and expected quantities',
  })
  @ApiCreatedEnvelope(WorkflowCountPlanResultDto)
  createCount(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Body() body: CountPlanDto,
  ) {
    return this.workflows.createCount(
      body,
      this.context(actor, 'count_internal.create', wh),
    );
  }
  @Post('counts/:id/assignment')
  @HttpCode(200)
  @RequireOrcaAction('count_internal.update')
  @RequireRoles('WAREHOUSE_MANAGER')
  @ApiOperation({
    summary: 'Reassign an unobserved count to another assigned Staff member',
  })
  @ApiOkEnvelope(WorkflowResultDto)
  assignCount(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: CountAssignmentDto,
  ) {
    return this.workflows.assignCount(
      id,
      body,
      this.context(actor, 'count_internal.update', wh),
    );
  }
  @Get('disposals')
  @RequireOrcaAction('disposition.read')
  @ApiOperation({
    summary: 'Read seller or warehouse scoped disposal requests',
  })
  @ApiOkEnvelope(WorkflowDisposalPageDto)
  disposals(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Query() q: WorkflowListQueryDto,
  ) {
    return this.workflows.dispositions(
      this.context(actor, 'disposition.read', wh),
      q.cursor,
    );
  }
  @Post('disposals')
  @RequireOrcaAction('disposition.create')
  @RequireRoles('SELLER_OWNER')
  @ApiOperation({
    summary:
      'Owner authorizes exact lot/quantity and reason; no stock mutation',
  })
  @ApiCreatedEnvelope(WorkflowResultDto)
  requestDisposal(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Body() body: DispositionRequestDto,
  ) {
    return this.workflows.requestDisposal(
      body,
      this.context(actor, 'disposition.create', wh),
    );
  }
  @Post('disposals/:id/review')
  @HttpCode(200)
  @RequireOrcaAction('disposition.update')
  @RequireRoles('WAREHOUSE_MANAGER')
  @ApiOperation({
    summary: 'Manager approves or rejects current consent or bounded policy',
  })
  @ApiOkEnvelope(WorkflowResultDto)
  reviewDisposal(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: WorkflowReviewDto,
  ) {
    return this.workflows.reviewDisposal(
      id,
      body,
      this.context(actor, 'disposition.update', wh),
    );
  }
  @Post('disposals/:id/revoke')
  @HttpCode(200)
  @RequireOrcaAction('disposition.update')
  @RequireRoles('SELLER_OWNER')
  @ApiOperation({ summary: 'Owner revokes unexecuted authorization' })
  @ApiOkEnvelope(WorkflowResultDto)
  revoke(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: WorkflowCommandDto,
  ) {
    return this.workflows.revokeDisposal(
      id,
      body,
      this.context(actor, 'disposition.update', wh),
    );
  }
  @Post('disposals/:id/evidence')
  @HttpCode(200)
  @RequireOrcaAction('inventory.update')
  @RequireRoles('WAREHOUSE_STAFF')
  @ApiOperation({ summary: 'Sign private image for approved disposal' })
  @ApiOkEnvelope(EvidenceUpload)
  disposalEvidence(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: WorkflowEvidenceDto,
  ) {
    return this.workflows.disposalEvidence(
      id,
      body,
      this.context(actor, 'inventory.update', wh),
    );
  }
  @Post('disposals/:id/execute')
  @HttpCode(200)
  @RequireOrcaAction('inventory.update')
  @RequireRoles('WAREHOUSE_STAFF')
  @ApiOperation({
    summary:
      'Verify scans/evidence and atomically commit DISPOSE plus one billing intent',
  })
  @ApiOkEnvelope(WorkflowResultDto)
  execute(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: DispositionConfirmDto,
  ) {
    return this.workflows.executeDisposal(
      id,
      body,
      this.context(actor, 'inventory.update', wh),
    );
  }
  @Get('putback-options')
  @RequireOrcaAction('execution.read')
  @RequireRoles('WAREHOUSE_MANAGER')
  @ApiOperation({
    summary: 'Cancelled pick provenance, active bins and warehouse Staff',
  })
  @ApiOkEnvelope(WorkflowPutbackOptionsDto)
  async putbackOptions(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
  ) {
    const options = await this.workflows.putbackOptions(
      this.context(actor, 'execution.read', wh),
    );
    return { ...options, staff: await this.staff.putawayOptions(actor, wh) };
  }
  @Post('putbacks/:id/retarget')
  @HttpCode(200)
  @RequireOrcaAction('execution.update')
  @RequireRoles('WAREHOUSE_MANAGER')
  @ApiOperation({
    summary:
      'Retarget/reassign pending putback without changing source or quantity',
  })
  @ApiOkEnvelope(WorkflowResultDto)
  retarget(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: PutbackRetargetDto,
  ) {
    return this.workflows.retargetPutback(
      id,
      body,
      this.context(actor, 'execution.update', wh),
    );
  }
  @Get('putbacks')
  @RequireOrcaAction('execution.read')
  @ApiOperation({ summary: 'Read assigned putback tasks' })
  @ApiOkEnvelope(WorkflowPutbackPageDto)
  putbacks(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Query() q: WorkflowListQueryDto,
  ) {
    return this.workflows.putbacks(
      this.context(actor, 'execution.read', wh),
      q.cursor,
    );
  }
  @Post('putbacks')
  @RequireOrcaAction('execution.create')
  @RequireRoles('WAREHOUSE_MANAGER')
  @ApiOperation({
    summary:
      'Manager plans bounded restoration from confirmed pick of safely cancelled parcel',
  })
  @ApiCreatedEnvelope(WorkflowResultDto)
  requestPutback(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Body() body: PutbackRequestDto,
  ) {
    return this.workflows.requestPutback(
      body,
      this.context(actor, 'execution.create', wh),
    );
  }
  @Post('putbacks/:id/confirm')
  @HttpCode(200)
  @RequireOrcaAction('inventory.update')
  @RequireRoles('WAREHOUSE_STAFF')
  @ApiOperation({
    summary: 'Assigned Staff scans and restores exact picked provenance once',
  })
  @ApiOkEnvelope(WorkflowResultDto)
  confirm(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: PutbackConfirmDto,
  ) {
    return this.workflows.confirmPutback(
      id,
      body,
      this.context(actor, 'inventory.update', wh),
    );
  }
  @Get('counts/evidence/:id')
  @RequireOrcaAction('count_internal.read')
  @ApiOperation({
    summary:
      'Short-lived private count evidence URL for assigned reviewer/picker',
  })
  @ApiOkEnvelope(EvidenceDownload)
  countDownload(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.workflows.evidenceDownload(
      'count',
      id,
      this.context(actor, 'count_internal.read', wh),
    );
  }
  @Get('disposals/evidence/:id')
  @RequireOrcaAction('disposition.read')
  @RequireRoles('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @ApiOperation({ summary: 'Short-lived private disposal evidence URL' })
  @ApiOkEnvelope(EvidenceDownload)
  disposalDownload(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' })) wh: string,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.workflows.evidenceDownload(
      'disposal',
      id,
      this.context(actor, 'disposition.read', wh),
    );
  }
}
