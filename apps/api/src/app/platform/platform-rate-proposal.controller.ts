import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import type { OrcaPlatformRlsContext } from '@orca/db';
import {
  CurrentUser,
  RequireRoles,
  buildOrcaContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  CreateRateProposalDto,
  DecideRateProposalDto,
  RateProposalListQueryDto,
  RateProposalService,
  type ProposedCarrierRule,
} from '@orca/platform';
import { RulesService } from '@orca/rules';

@ApiTags('Platform - Rate intelligence')
@ApiBearerAuth()
@RequireRoles('ORCA_ADMIN', 'OPS_DISPATCHER')
@Controller('v1/platform/rate-intelligence')
export class PlatformRateProposalController {
  constructor(
    private readonly proposals: RateProposalService,
    private readonly rules: RulesService,
  ) {}

  private context(
    actor: AuthPrincipal,
    action: OrcaPlatformRlsContext['action'],
  ) {
    const context = buildOrcaContext(actor, action);
    if (context.actorScope !== 'PLATFORM') throw new ForbiddenException();
    return context;
  }

  @Get('quotes')
  @ApiOperation({
    summary: 'Compare the newest carrier quotes per sample route',
  })
  quotes(@CurrentUser() actor: AuthPrincipal) {
    return this.proposals.latestQuotes(
      this.context(actor, 'carrier_purchase.read'),
    );
  }

  @Get('alerts')
  @ApiOperation({
    summary: 'List price change alerts raised by completed collections',
  })
  alerts(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: RateProposalListQueryDto,
  ) {
    return this.proposals.alerts(
      this.context(actor, 'carrier_purchase.read'),
      query.limit,
    );
  }

  @Get('proposals')
  @ApiOperation({
    summary: 'List rule proposals generated from collected quotes',
  })
  list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: RateProposalListQueryDto,
  ) {
    return this.proposals.list(
      this.context(actor, 'carrier_purchase.read'),
      query.limit,
    );
  }

  @Get('proposals/:id')
  @ApiOperation({
    summary:
      'Read one proposal with its proposed rules and per-route decisions',
  })
  get(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.proposals.get(this.context(actor, 'carrier_purchase.read'), id);
  }

  @Post('proposals')
  @ApiOperation({
    summary:
      'Optimise the newest sandbox quotes for an objective and store a pending proposal',
  })
  generate(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: CreateRateProposalDto,
  ) {
    return this.proposals.generate(
      this.context(actor, 'carrier_purchase.create'),
      body.objective ?? 'CHEAPEST',
      body.maxDeliveryDays ?? null,
    );
  }

  @Post('proposals/:id/approve')
  @ApiOperation({
    summary:
      'Approve a proposal: publish its rules, remove the rules of earlier proposals for the same tier, then record the decision',
  })
  async approve(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DecideRateProposalDto,
  ) {
    const proposal = await this.proposals.get(
      this.context(actor, 'carrier_purchase.read'),
      id,
    );
    if (proposal.status !== 'PENDING')
      throw new BadRequestException('The proposal was already decided.');
    const definitions = this.proposals.ruleDefinitions(
      id,
      proposal.proposedRules as unknown as ProposedCarrierRule[],
      proposal.objective,
    );
    if (!definitions.length)
      throw new BadRequestException('The proposal has no rules to publish.');
    const reason = `Duyệt đề xuất ${id}: ${body.note.trim()}`.slice(0, 500);
    const published: string[] = [];
    for (const { operationKey, definition } of definitions) {
      const draft = await this.rules.create(
        actor,
        definition,
        reason,
        operationKey,
      );
      const rule = await this.rules.publish(
        actor,
        draft.id,
        draft.version,
        reason,
      );
      published.push(rule.id);
    }
    const previous = await this.proposals.previouslyPublishedRuleIds(
      this.context(actor, 'carrier_purchase.read'),
      id,
    );
    for (const ruleId of previous) {
      // Rules of an earlier proposal for the same tier are replaced, enabled or not. Removal is
      // a soft delete that keeps the version history; a rule already removed is skipped.
      await this.rules
        .get(actor, ruleId)
        .then((rule) => this.rules.remove(actor, ruleId, rule.version, reason))
        .catch(() => undefined);
    }
    return this.proposals.decide(
      this.context(actor, 'carrier_purchase.update'),
      id,
      'APPROVED',
      body.note,
      published,
    );
  }

  @Delete('proposals/:id')
  @ApiOperation({
    summary: 'Delete a proposal that was not approved; its price alerts reopen',
  })
  remove(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.proposals.remove(
      this.context(actor, 'carrier_purchase.update'),
      id,
    );
  }

  @Post('proposals/:id/reject')
  @ApiOperation({ summary: 'Reject a proposal; nothing is published' })
  reject(
    @CurrentUser() actor: AuthPrincipal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DecideRateProposalDto,
  ) {
    return this.proposals.decide(
      this.context(actor, 'carrier_purchase.update'),
      id,
      'REJECTED',
      body.note,
    );
  }
}
