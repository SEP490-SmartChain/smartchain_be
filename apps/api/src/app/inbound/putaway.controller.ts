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
  PlatformStaffService,
  RequireOrcaAction,
  RequireRoles,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  PutawayAssignmentDto,
  PutawayConfirmationDto,
  PutawayQueryDto,
  PutawayLabelVerificationDto,
  PutawayConfirmationService,
} from '@orca/inventory';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';
import {
  PutawayListDto,
  PutawayPlacementHistoryDto,
  PutawayPlacementOptionsDto,
  PutawayResultDto,
  PutawayStaffDto,
  PutawayWaitingListDto,
} from './putaway-response.dto';
@ApiTags('inbound')
@ApiBearerAuth()
@ApiErrorEnvelope(403, 'Current assigned warehouse role is required')
@ApiErrorEnvelope(404, 'Task is outside this assigned warehouse')
@Controller('v1/warehouses/:warehouseId/putaway')
export class PutawayController {
  constructor(
    private readonly putaway: PutawayConfirmationService,
    private readonly staff: PlatformStaffService,
  ) {}
  @Get('waiting')
  @RequireRoles('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @RequireOrcaAction('asn.read')
  @ApiOperation({
    summary:
      'Reviewed receipt quantities awaiting putaway planning, with current physical blockers',
  })
  @ApiOkEnvelope(PutawayWaitingListDto)
  waiting(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
    @Query() query: PutawayQueryDto,
  ) {
    return this.putaway.waiting(
      orcaDatabaseContext(actor, 'asn.read', { warehouseId: warehouse }),
      query.cursor,
    );
  }
  @Get()
  @RequireRoles('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @RequireOrcaAction('putaway.read')
  @ApiOperation({
    summary:
      'UC-42/43: Read open and assigned inbound putaway tasks; minimal SKU/bin/lot projection',
  })
  @ApiOkEnvelope(PutawayListDto)
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
    @Query() query: PutawayQueryDto,
  ) {
    return this.putaway.list(
      orcaDatabaseContext(actor, 'putaway.read', { warehouseId: warehouse }),
      query.cursor,
    );
  }
  @Get('staff')
  @RequireRoles('WAREHOUSE_MANAGER')
  @RequireOrcaAction('putaway.read')
  @ApiOperation({
    summary:
      'UC-42: Manager selects live Staff assigned to this warehouse; no email/credentials',
  })
  @ApiOkEnvelope(PutawayStaffDto, { isArray: true })
  staffOptions(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
  ) {
    return this.staff.putawayOptions(actor, warehouse);
  }
  @Post(':taskId/assignment')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF')
  @RequireOrcaAction('putaway.update')
  @ApiOperation({
    summary:
      'UC-42: Manager assigns live Staff; Staff self-claims an OPEN task with versioned immutable evidence',
  })
  @ApiOkEnvelope(PutawayResultDto)
  @ApiErrorEnvelope(409, 'Stale, previously assigned or ineligible source')
  assign(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
    @Param('taskId', new ParseUUIDPipe({ version: '4' })) task: string,
    @Body() input: PutawayAssignmentDto,
  ) {
    return this.putaway.assign(
      task,
      input,
      orcaDatabaseContext(actor, 'putaway.update', { warehouseId: warehouse }),
    );
  }
  @Get(':taskId/placement-options')
  @RequireRoles('WAREHOUSE_STAFF')
  @RequireOrcaAction('inventory.update')
  @ApiOperation({
    summary:
      'UC-43: Find compatible storage and available unit counts for the assigned Staff task',
  })
  @ApiOkEnvelope(PutawayPlacementOptionsDto)
  placementOptions(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
    @Param('taskId', new ParseUUIDPipe({ version: '4' })) task: string,
  ) {
    return this.putaway.placementOptions(
      task,
      orcaDatabaseContext(actor, 'inventory.update', {
        warehouseId: warehouse,
      }),
    );
  }
  @Get(':taskId/placements')
  @RequireRoles('WAREHOUSE_MANAGER')
  @RequireOrcaAction('putaway.read')
  @ApiOperation({
    summary:
      'UC-43: Read the latest physical placements for a task in the assigned warehouse',
  })
  @ApiOkEnvelope(PutawayPlacementHistoryDto, { isArray: true })
  placementHistory(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
    @Param('taskId', new ParseUUIDPipe({ version: '4' })) task: string,
  ) {
    return this.putaway.placementHistory(
      task,
      orcaDatabaseContext(actor, 'putaway.read', { warehouseId: warehouse }),
    );
  }
  @Get(':taskId/labels')
  @RequireRoles('WAREHOUSE_MANAGER')
  @RequireOrcaAction('putaway.read')
  labels(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('taskId', new ParseUUIDPipe({ version: '4' })) taskId: string,
  ) {
    return this.putaway.labelDetails(
      taskId,
      orcaDatabaseContext(actor, 'putaway.read', { warehouseId }),
    );
  }

  @Post(':taskId/labels/verification')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_MANAGER')
  @RequireOrcaAction('putaway.update')
  verifyLabels(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouseId: string,
    @Param('taskId', new ParseUUIDPipe({ version: '4' })) taskId: string,
    @Body() input: PutawayLabelVerificationDto,
  ) {
    return this.putaway.verifyLabels(
      taskId,
      input.expectedVersion,
      input.binBarcode,
      orcaDatabaseContext(actor, 'putaway.update', { warehouseId }),
    );
  }

  @Post(':taskId/confirmation')
  @HttpCode(200)
  @RequireRoles('WAREHOUSE_STAFF')
  @RequireOrcaAction('inventory.update')
  @ApiOperation({
    summary:
      'UC-43: Assigned Staff confirms part or all of the remaining quantity in a scanned storage bin. Stock movement and replay are atomic.',
  })
  @ApiOkEnvelope(PutawayResultDto)
  @ApiErrorEnvelope(
    409,
    'Stale task, mismatched scans, blocked lot or changed ownership/capacity',
  )
  confirm(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
    @Param('taskId', new ParseUUIDPipe({ version: '4' })) task: string,
    @Body() input: PutawayConfirmationDto,
  ) {
    return this.putaway.confirm(
      task,
      input,
      orcaDatabaseContext(actor, 'inventory.update', {
        warehouseId: warehouse,
      }),
    );
  }
}
