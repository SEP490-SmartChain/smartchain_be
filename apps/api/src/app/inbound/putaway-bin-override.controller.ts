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
} from '@smartchain/iam';
import {
  PutawayBinOverrideService,
  PutawayBinOverrideDto,
  PutawayBinOptionsQueryDto,
} from '@smartchain/inventory';

import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

class BinOptionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() code!: string;
}
class BinOptionsDto {
  @ApiProperty({ format: 'uuid' }) taskId!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ type: [BinOptionDto] }) items!: BinOptionDto[];
  @ApiProperty() moreBins!: boolean;
}
class BinOverrideResultDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) taskId!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'uuid' }) fromBinId!: string;
  @ApiProperty({ format: 'uuid' }) toBinId!: string;
  @ApiProperty() fromBinCode!: string;
  @ApiProperty() toBinCode!: string;
  @ApiProperty() reason!: string;
  @ApiProperty({ format: 'uuid' }) actorId!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

@ApiTags('inbound')
@ApiBearerAuth()
@RequireRoles('WAREHOUSE_MANAGER')
@ApiErrorEnvelope(
  403,
  'Only the current assigned Warehouse Manager may review/change a suggested bin',
)
@ApiErrorEnvelope(404, 'Task is outside the assigned warehouse')
@Controller('v1/warehouses/:warehouseId/putaway/:taskId')
export class PutawayBinOverrideController {
  constructor(private readonly bins: PutawayBinOverrideService) {}

  @Get('bin-options')
  @RequireOrcaAction('putaway.update')
  @ApiOperation({
    summary:
      'SS-1304 / UC-42: Find compatible storage bins for the whole unconfirmed task; capacity includes open tasks',
  })
  @ApiOkEnvelope(BinOptionsDto)
  options(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
    @Param('taskId', new ParseUUIDPipe({ version: '4' })) task: string,
    @Query() query: PutawayBinOptionsQueryDto,
  ) {
    return this.bins.options(
      task,
      orcaDatabaseContext(actor, 'putaway.update', { warehouseId: warehouse }),
      query.search,
    );
  }

  @Get('bin-overrides')
  @RequireOrcaAction('putaway.read')
  @ApiOperation({
    summary:
      'SS-1304: Read the latest 100 immutable Manager bin decisions, newest revision first',
  })
  @ApiOkEnvelope(BinOverrideResultDto, { isArray: true })
  history(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
    @Param('taskId', new ParseUUIDPipe({ version: '4' })) task: string,
  ) {
    return this.bins.history(
      task,
      orcaDatabaseContext(actor, 'putaway.read', { warehouseId: warehouse }),
    );
  }

  @Post('bin-override')
  @HttpCode(200)
  @RequireOrcaAction('putaway.update')
  @ApiOperation({
    summary:
      'SS-1304 / UC-42: Manager changes a suggested bin with reason, version and durable operation; no physical stock effect',
  })
  @ApiOkEnvelope(BinOverrideResultDto)
  @ApiErrorEnvelope(
    409,
    'Stale/completed task, incompatible ownership/QC/capacity or changed replay payload',
  )
  overrideBin(
    @CurrentUser() actor: AuthPrincipal,
    @Param('warehouseId', new ParseUUIDPipe({ version: '4' }))
    warehouse: string,
    @Param('taskId', new ParseUUIDPipe({ version: '4' })) task: string,
    @Body() input: PutawayBinOverrideDto,
  ) {
    return this.bins.overrideBin(
      task,
      input,
      orcaDatabaseContext(actor, 'putaway.update', { warehouseId: warehouse }),
    );
  }
}
