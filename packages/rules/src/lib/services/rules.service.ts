import { Injectable, Optional } from '@nestjs/common';
import { decide, type AuthzPrincipal } from '@smartchain/iam';
import {
  ApplicationError,
  RoutingTargetDirectory,
  type CursorPaginatedData,
  type RoutingTargetKind,
  type RoutingTargetOption,
} from '@smartchain/shared';

import {
  MAX_PRIORITY,
  parseReason,
  parseRuleDefinition,
  parseVersion,
  referencedWarehouses,
  ruleError,
  type RuleDefinition,
  type RuleRecord,
  type RuleVersion,
} from '../domain/rule-configuration';
import { MAX_RULES } from '../domain/rule-snapshot';
import type {
  RuleEvaluation,
  RuleFacts,
  RuleType,
} from '../domain/rule-engine.types';
import {
  RuleConfigurationRepository,
  type RuleContext,
} from '../ports/rule-configuration.repository';
import { RuleSnapshotCache } from '../ports/rule-snapshot-cache';
import { RuleEngine } from './rule-engine.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class RulesService {
  constructor(
    private readonly repository: RuleConfigurationRepository,
    private readonly cache: RuleSnapshotCache,
    private readonly engine: RuleEngine,
    @Optional() private readonly targets?: RoutingTargetDirectory,
  ) {}

  targetsList(
    actor: AuthzPrincipal,
    query: { kind: RoutingTargetKind; cursor?: string; limit: number },
  ): Promise<CursorPaginatedData<RoutingTargetOption>> {
    this.context(actor);
    this.query({ limit: query.limit, cursor: query.cursor });
    if (query.kind !== 'WAREHOUSE' && query.kind !== 'CARRIER_SERVICE')
      throw ruleError('INVALID_CONFIGURATION');
    if (!this.targets) throw ruleError('DEPENDENCY_UNAVAILABLE');
    return this.targets.list({ platformUserId: actor.userId, ...query });
  }

  list(
    actor: AuthzPrincipal,
    query: { kind?: RuleType; cursor?: string; limit: number },
  ): Promise<CursorPaginatedData<RuleRecord>> {
    const context = this.context(actor);
    this.query(query);
    return this.repository.list(context, query);
  }

  get(actor: AuthzPrincipal, id: string): Promise<RuleRecord> {
    return this.repository.get(this.context(actor), this.id(id));
  }

  history(
    actor: AuthzPrincipal,
    id: string,
    query: { cursor?: string; limit: number },
  ): Promise<CursorPaginatedData<RuleVersion>> {
    const context = this.context(actor);
    this.query(query);
    return this.repository.history(context, this.id(id), query);
  }

  async create(
    actor: AuthzPrincipal,
    input: unknown,
    reason: unknown,
    operationKey?: string,
  ): Promise<RuleRecord> {
    const context = this.context(actor);
    const definition = parseRuleDefinition(input);
    this.context(actor, definition.warehouseId);
    if (operationKey !== undefined) this.id(operationKey);
    return this.repository.create(
      context,
      definition,
      parseReason(reason),
      operationKey,
    );
  }

  async edit(
    actor: AuthzPrincipal,
    id: string,
    expectedVersion: number,
    input: unknown,
    reason: unknown,
  ): Promise<RuleRecord> {
    const context = this.context(actor);
    const definition = parseRuleDefinition(input);
    this.context(actor, definition.warehouseId);
    return this.repository.change(
      context,
      this.id(id),
      parseVersion(expectedVersion),
      { operation: 'EDIT', definition },
      parseReason(reason),
    );
  }

  async publish(
    actor: AuthzPrincipal,
    id: string,
    expectedVersion: number,
    reason: unknown,
  ): Promise<RuleRecord> {
    const context = this.context(actor);
    this.id(id);
    parseVersion(expectedVersion);
    const explanation = parseReason(reason);
    const current = await this.repository.get(context, id);
    if (current.version !== expectedVersion) throw ruleError('STALE_VERSION');
    this.context(actor, current.warehouseId);
    await this.verify(actor, current);
    return this.repository.change(
      context,
      id,
      expectedVersion,
      { operation: 'PUBLISH' },
      explanation,
    );
  }

  async rollback(
    actor: AuthzPrincipal,
    id: string,
    expectedVersion: number,
    targetVersion: number,
    reason: unknown,
  ): Promise<RuleRecord> {
    const context = this.context(actor);
    this.id(id);
    parseVersion(expectedVersion);
    parseVersion(targetVersion);
    const explanation = parseReason(reason);
    const current = await this.repository.get(context, id);
    if (current.version !== expectedVersion) throw ruleError('STALE_VERSION');
    const definition = await this.repository.definitionAt(
      context,
      id,
      targetVersion,
    );
    this.context(actor, definition.warehouseId);
    await this.verify(actor, definition);
    return this.repository.change(
      context,
      id,
      expectedVersion,
      { operation: 'ROLLBACK', targetVersion },
      explanation,
    );
  }

  disable(
    actor: AuthzPrincipal,
    id: string,
    expectedVersion: number,
    reason: unknown,
  ): Promise<RuleRecord> {
    return this.repository.change(
      this.context(actor),
      this.id(id),
      parseVersion(expectedVersion),
      { operation: 'DISABLE' },
      parseReason(reason),
    );
  }

  remove(
    actor: AuthzPrincipal,
    id: string,
    expectedVersion: number,
    reason: unknown,
  ): Promise<RuleRecord> {
    return this.repository.change(
      this.context(actor),
      this.id(id),
      parseVersion(expectedVersion),
      { operation: 'DELETE' },
      parseReason(reason),
    );
  }

  reorder(
    actor: AuthzPrincipal,
    entries: readonly {
      id: string;
      expectedVersion: number;
      priority: number;
    }[],
    reason: unknown,
  ): Promise<readonly RuleRecord[]> {
    const context = this.context(actor);
    if (
      !Array.isArray(entries) ||
      entries.length < 1 ||
      entries.length > MAX_RULES ||
      new Set(entries.map((entry) => entry.id)).size !== entries.length
    )
      throw ruleError('INVALID_CONFIGURATION');
    for (const entry of entries) {
      this.id(entry.id);
      parseVersion(entry.expectedVersion);
      if (
        !Number.isInteger(entry.priority) ||
        entry.priority < 0 ||
        entry.priority > MAX_PRIORITY
      )
        throw ruleError('INVALID_CONFIGURATION');
    }
    return this.repository.reorder(context, entries, parseReason(reason));
  }

  /** Server-side callers supply verified facts. HTTP configuration endpoints never accept order facts. */
  async evaluate(
    actor: AuthzPrincipal,
    kind: RuleType,
    facts: RuleFacts,
  ): Promise<RuleEvaluation | null> {
    const context = this.context(actor);
    if (kind !== 'ALLOCATION' && kind !== 'CARRIER')
      throw ruleError('INVALID_CONFIGURATION');
    const pointers = await this.repository.effective(context, kind);
    const rules = await Promise.all(
      pointers.map(async ({ id, version }) => {
        const cached = await this.cache.get(id, version);
        const snapshot =
          cached?.kind === kind
            ? cached
            : await this.repository.published(context, id, version);
        if (snapshot.kind !== kind) throw ruleError('INVALID_CONFIGURATION');
        if (cached?.kind !== kind) await this.cache.put(snapshot);
        return snapshot;
      }),
    );
    return this.engine.evaluate(kind, { ...facts, rules });
  }

  private async verify(
    actor: AuthzPrincipal,
    input: RuleDefinition,
  ): Promise<void> {
    if (!this.targets) throw ruleError('DEPENDENCY_UNAVAILABLE');
    const carrierServiceIds =
      'carrierServiceId' in input.action
        ? [input.action.carrierServiceId, ...input.action.fallbackServiceIds]
        : [];
    if (
      !(await this.targets.verify({
        platformUserId: actor.userId,
        warehouseId: input.warehouseId,
        referencedWarehouseIds: referencedWarehouses(input.condition),
        carrierServiceIds,
      }))
    )
      throw ruleError('INVALID_DEPENDENCY');
  }

  private context(
    actor: AuthzPrincipal,
    warehouseId?: string | null,
  ): RuleContext {
    if (!decide(actor, 'routing.rule.set', { warehouseId }).allowed)
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
        message: 'Routing configuration requires an authorized platform actor.',
        messageKey: 'common.forbidden',
      });
    return {
      actorScope: 'PLATFORM',
      platformUserId: actor.userId,
      action: 'rule.read',
    };
  }

  private id(id: string): string {
    if (typeof id !== 'string' || !UUID.test(id))
      throw ruleError('INVALID_CONFIGURATION');
    return id;
  }
  private query(query: {
    kind?: RuleType;
    cursor?: string;
    limit: number;
  }): void {
    if (
      !Number.isInteger(query.limit) ||
      query.limit < 1 ||
      query.limit > 100 ||
      (query.kind !== undefined &&
        query.kind !== 'ALLOCATION' &&
        query.kind !== 'CARRIER')
    )
      throw ruleError('INVALID_CONFIGURATION');
    if (query.cursor !== undefined) this.id(query.cursor);
  }
}
