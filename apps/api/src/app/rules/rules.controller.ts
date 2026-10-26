import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequireAction, type AuthPrincipal } from '@orca/iam';
import {
  CreateRuleDto,
  EditRuleDto,
  ReorderRulesDto,
  RollbackRuleDto,
  RuleHistoryResponseDto,
  RuleListQueryDto,
  RuleResponseDto,
  RuleTargetQueryDto,
  RuleTargetResponseDto,
  RulesService,
  RuleVersionCommandDto,
  RuleSimulationDto,
  RuleSimulationResponseDto,
} from '@orca/rules';
import { CursorPaginationQueryDto } from '@orca/shared';
import {
  ApiCreatedEnvelope,
  ApiErrorEnvelope,
  ApiOkEnvelope,
  ApiPaginatedEnvelope,
} from '../common/openapi/api-envelope.decorator';

@ApiTags('Routing rules')
@ApiBearerAuth()
@RequireAction('routing.rule.set')
@ApiErrorEnvelope(
  400,
  'RULES.INVALID_CONFIGURATION, RULES.INVALID_SNAPSHOT or RULES.INVALID_DEPENDENCY',
)
@ApiErrorEnvelope(401, 'AUTH.UNAUTHENTICATED')
@ApiErrorEnvelope(403, 'AUTH.FORBIDDEN')
@ApiErrorEnvelope(404, 'RULES.NOT_FOUND')
@ApiErrorEnvelope(409, 'RULES.STALE_VERSION or RULES.IDEMPOTENCY_CONFLICT')
@ApiErrorEnvelope(503, 'RULES.DEPENDENCY_UNAVAILABLE')
@Controller('v1/rules')
export class RulesController {
  constructor(private readonly rules: RulesService) {}

  @Get()
  @ApiOperation({
    summary:
      'List platform rule drafts and publication pointers in the actor scope',
  })
  @ApiPaginatedEnvelope(RuleResponseDto)
  list(@CurrentUser() actor: AuthPrincipal, @Query() query: RuleListQueryDto) {
    return this.rules.list(actor, query);
  }

  @Post()
  @ApiOperation({ summary: 'Create a disabled versioned draft' })
  @ApiCreatedEnvelope(RuleResponseDto)
  create(@CurrentUser() actor: AuthPrincipal, @Body() input: CreateRuleDto) {
    return this.rules.create(
      actor,
      input.definition,
      input.reason,
      input.operationKey,
    );
  }

  @Put('priority')
  @ApiOperation({
    summary:
      'Atomically reorder drafts; publish each affected draft to activate its new priority',
  })
  @ApiOkEnvelope(RuleResponseDto, { isArray: true })
  reorder(@CurrentUser() actor: AuthPrincipal, @Body() input: ReorderRulesDto) {
    return this.rules.reorder(actor, input.entries, input.reason);
  }

  @Get('targets')
  @ApiPaginatedEnvelope(RuleTargetResponseDto)
  targets(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: RuleTargetQueryDto,
  ) {
    return this.rules.targetsList(actor, query);
  }

  @Post('simulate')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'UC-77/98: read-only rule preview with optional synthetic stock/tariff projections',
  })
  @ApiOkEnvelope(RuleSimulationResponseDto)
  @ApiErrorEnvelope(400, 'RULES.INVALID_FACTS or RULES.INVALID_DEPENDENCY')
  simulate(
    @CurrentUser() actor: AuthPrincipal,
    @Body() input: RuleSimulationDto,
  ) {
    return this.rules.simulate(actor, {
      kind: input.kind,
      sample: input.sample,
      ...(input.candidate !== undefined ? { candidate: input.candidate } : {}),
      ...(input.projection !== undefined
        ? { projection: input.projection }
        : {}),
    });
  }

  @Get(':id')
  @ApiOkEnvelope(RuleResponseDto)
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.rules.get(actor, id);
  }

  @Get(':id/versions')
  @ApiPaginatedEnvelope(RuleHistoryResponseDto)
  history(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: CursorPaginationQueryDto,
  ) {
    return this.rules.history(actor, id, query);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Replace a draft; the published version keeps taking effect',
  })
  @ApiOkEnvelope(RuleResponseDto)
  edit(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: EditRuleDto,
  ) {
    return this.rules.edit(
      actor,
      id,
      input.expectedVersion,
      input.definition,
      input.reason,
    );
  }

  @Post(':id/publish')
  @ApiOperation({
    summary:
      'Validate dependencies and publish the draft as a new audited version',
  })
  @ApiCreatedEnvelope(RuleResponseDto)
  publish(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: RuleVersionCommandDto,
  ) {
    return this.rules.publish(actor, id, input.expectedVersion, input.reason);
  }

  @Post(':id/disable')
  @ApiCreatedEnvelope(RuleResponseDto)
  disable(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: RuleVersionCommandDto,
  ) {
    return this.rules.disable(actor, id, input.expectedVersion, input.reason);
  }

  @Post(':id/rollback')
  @ApiOperation({
    summary:
      'Clone a historical configuration into a new published version; old evidence remains immutable',
  })
  @ApiCreatedEnvelope(RuleResponseDto)
  rollback(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: RollbackRuleDto,
  ) {
    return this.rules.rollback(
      actor,
      id,
      input.expectedVersion,
      input.targetVersion,
      input.reason,
    );
  }

  @Delete(':id')
  @ApiOkEnvelope(RuleResponseDto)
  remove(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() input: RuleVersionCommandDto,
  ) {
    return this.rules.remove(actor, id, input.expectedVersion, input.reason);
  }
}
