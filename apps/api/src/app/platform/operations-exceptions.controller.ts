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
  RequireOrcaAction,
  RequireRoles,
  WarehouseQueryScope,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  ExceptionCommandDto,
  ExceptionCommandResultDto,
  ExceptionDetailDto,
  ExceptionListDto,
  ExceptionQueryDto,
  OperationsExceptionService,
  ExceptionCorrectionDto,
  ExceptionCorrectionSourceDto,
} from '@orca/platform';
import {
  ApiErrorEnvelope,
  ApiOkEnvelope,
} from '../common/openapi/api-envelope.decorator';

@Controller('v1/operations/exceptions')
@ApiTags('operations-exceptions')
@ApiBearerAuth()
@ApiErrorEnvelope(401, 'Authentication required')
@ApiErrorEnvelope(403, 'Live role and resource scope required')
export class OperationsExceptionsController {
  constructor(private readonly exceptions: OperationsExceptionService) {}
  @Get(':id/correction')
  @RequireRoles('OPS_DISPATCHER')
  @RequireOrcaAction('exception.update')
  @ApiOkEnvelope(ExceptionCorrectionSourceDto)
  @ApiOperation({
    summary:
      'UC-114: Ops-only editable address and supported location codes; no names, phones or financial fields',
  })
  correctionSource(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.exceptions.correctionSource(
      orcaDatabaseContext(actor, 'exception.update'),
      id,
    );
  }
  @Post(':id/correction')
  @HttpCode(200)
  @RequireRoles('OPS_DISPATCHER')
  @RequireOrcaAction('exception.update')
  @ApiOkEnvelope(ExceptionCommandResultDto)
  @ApiErrorEnvelope(
    409,
    'Source is no longer editable, record version is stale or operation content conflicts',
  )
  @ApiOperation({
    summary:
      'UC-114: correct permitted blocked-order address, preserve old/new audit and retry normalization atomically',
  })
  correct(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() input: ExceptionCorrectionDto,
  ) {
    return this.exceptions.command(
      orcaDatabaseContext(actor, 'exception.update'),
      id,
      {
        operationId: input.operationId,
        expectedVersion: input.expectedVersion,
        kind: 'RETRY',
        note: input.note,
        correction: {
          expectedOrderVersion: input.expectedOrderVersion,
          recipientAddress: input.recipientAddress,
          toProvinceCode: input.toProvinceCode,
          toWardCode: input.toWardCode,
        },
      },
    );
  }
  @Get()
  @RequireOrcaAction('exception.read')
  @WarehouseQueryScope()
  @ApiOkEnvelope(ExceptionListDto)
  @ApiOperation({
    summary:
      'UC-112: bounded, scoped exception list without job payloads, raw errors or financial data',
  })
  list(@CurrentUser() actor: AuthPrincipal, @Query() query: ExceptionQueryDto) {
    return this.exceptions.list(
      orcaDatabaseContext(actor, 'exception.read', {
        warehouseId: query.warehouseId,
      }),
      query,
    );
  }
  @Get(':id')
  @RequireOrcaAction('exception.read')
  @ApiOkEnvelope(ExceptionDetailDto)
  @ApiOperation({
    summary:
      'UC-112: scoped investigation history and business resolution eligibility',
  })
  detail(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.exceptions.detail(
      orcaDatabaseContext(actor, 'exception.read'),
      id,
    );
  }
  @Post(':id/operations')
  @HttpCode(200)
  @RequireRoles('OPS_DISPATCHER')
  @RequireOrcaAction('exception.update')
  @ApiErrorEnvelope(
    409,
    'Stale version, completed source or conflicting operation reference',
  )
  @ApiOkEnvelope(ExceptionCommandResultDto)
  @ApiOperation({
    summary:
      'UC-112/113: versioned notes, assignment, verified resolution or durable business retry',
  })
  command(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() command: ExceptionCommandDto,
  ) {
    return this.exceptions.command(
      orcaDatabaseContext(actor, 'exception.update'),
      id,
      command,
    );
  }
}
