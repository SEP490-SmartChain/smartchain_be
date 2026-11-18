import { Injectable, Optional } from '@nestjs/common';
import { decide, type AuthzPrincipal } from '@orca/iam';
import {
  ApplicationError,
  AllocationSimulationPort,
  CarrierSimulationPort,
  invalidSimulationInput,
  simulationMoney,
  RoutingTargetDirectory,
  type CursorPaginatedData,
  type RoutingTargetKind,
  type RoutingTargetOption,
} from '@orca/shared';

import {
  MAX_PRIORITY,
  assertWritableStrategy,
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
import {
  missingSimulationFields,
  parseSimulationInput,
  type SimulationResult,
  type SimulationRule,
  type SimulationTrace,
} from '../domain/rule-simulation';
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
    @Optional()
    private readonly allocationSimulation?: AllocationSimulationPort,
    @Optional() private readonly carrierSimulation?: CarrierSimulationPort,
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
    assertWritableStrategy(input);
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
    assertWritableStrategy(input);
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

  /** Synthetic policy preview only: no stock/order/booking/financial effects. */
  async simulate(
    actor: AuthzPrincipal,
    input: unknown,
  ): Promise<SimulationResult> {
    const context = this.context(actor);
    const request = parseSimulationInput(input);
    if (
      request.kind === 'ALLOCATION' &&
      !actor.roles.includes('OPS_DISPATCHER')
    )
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
        message: 'Allocation simulation requires Ops Dispatcher.',
        messageKey: 'common.forbidden',
      });
    if (!this.targets) throw ruleError('DEPENDENCY_UNAVAILABLE');
    const warehouseId =
      typeof request.sample.warehouseId === 'string'
        ? request.sample.warehouseId
        : null;
    if (
      !(await this.targets.verify({
        platformUserId: actor.userId,
        warehouseId,
        referencedWarehouseIds: [],
        carrierServiceIds: [],
      }))
    )
      throw ruleError('INVALID_DEPENDENCY');
    const pointers = await this.repository.effective(context, request.kind);
    if (pointers.length > MAX_RULES) throw ruleError('INVALID_CONFIGURATION');
    const loaded: SimulationRule[] = await Promise.all(
      pointers.map(async (pointer) => ({
        ...pointer,
        definition: await this.repository.definitionAt(
          context,
          pointer.id,
          pointer.version,
        ),
      })),
    );
    if (request.candidate) {
      const { ruleId, version } = request.candidate;
      const current = await this.repository.get(context, ruleId);
      if (current.kind !== request.kind || version > current.version)
        throw ruleError('NOT_FOUND');
      const definition =
        version === current.version
          ? parseRuleDefinition(currentDefinition(current))
          : await this.repository.definitionAt(context, ruleId, version);
      const index = loaded.findIndex((item) => item.id === ruleId);
      const preview = { id: ruleId, version, definition };
      if (index === -1) loaded.push(preview);
      else loaded[index] = preview;
    }
    if (
      loaded.length > MAX_RULES ||
      new Set(loaded.map((item) => item.id)).size !== loaded.length ||
      loaded.some((item) => item.definition.kind !== request.kind)
    )
      throw ruleError('INVALID_CONFIGURATION');
    const { sellerId, ...sample } = request.sample;
    const facts = { ...sample, tenantId: sellerId };
    const snapshots = loaded.map((item) => ({
      id: item.id,
      version: item.version,
      ...item.definition,
      isEnabled: true,
    }));
    // Definition-only metadata is excluded from the evaluator's strict snapshot contract.
    const snapshot = (item: (typeof snapshots)[number]) => ({
      id: item.id,
      version: item.version,
      kind: item.kind,
      priority: item.priority,
      exceptionTenantId: item.exceptionTenantId,
      condition: item.condition,
      action: item.action,
      isEnabled: true,
    });
    const eligible = snapshots.filter(
      (item) => item.warehouseId === null || item.warehouseId === warehouseId,
    );
    const selected = this.engine.evaluate(request.kind, {
      ...facts,
      rules: eligible.map(snapshot),
    });
    const trace: SimulationTrace[] = snapshots
      .map((item): SimulationTrace => {
        const missingFields = missingSimulationFields(item.condition, facts);
        const matches =
          this.engine.evaluate(request.kind, {
            ...facts,
            rules: [snapshot(item)],
          }) !== null;
        const outcome =
          item.exceptionTenantId !== null && item.exceptionTenantId !== sellerId
            ? 'OTHER_SELLER'
            : item.warehouseId !== null && item.warehouseId !== warehouseId
              ? 'OTHER_WAREHOUSE'
              : item.id === selected?.ruleId
                ? 'SELECTED'
                : matches
                  ? 'MATCHED'
                  : missingFields.length > 0
                    ? 'MISSING_FACTS'
                    : 'NOT_MATCHED';
        return {
          ruleId: item.id,
          ruleVersion: item.version,
          name: item.name,
          priority: item.priority,
          scope:
            item.exceptionTenantId === null ? 'GLOBAL' : 'SELLER_EXCEPTION',
          outcome,
          missingFields,
        };
      })
      .sort(
        (a, b) =>
          Number(b.scope === 'SELLER_EXCEPTION') -
            Number(a.scope === 'SELLER_EXCEPTION') ||
          a.priority - b.priority ||
          a.ruleId.localeCompare(b.ruleId),
      );
    const chosen = snapshots.find((item) => item.id === selected?.ruleId);
    const selectedTrace = trace.find((item) => item.outcome === 'SELECTED');
    const match =
      chosen && selectedTrace
        ? {
            ruleId: selectedTrace.ruleId,
            ruleVersion: selectedTrace.ruleVersion,
            name: selectedTrace.name,
            priority: selectedTrace.priority,
            scope: selectedTrace.scope,
            action:
              'carrierServiceId' in chosen.action
                ? {
                    carrierServiceId:
                      chosen.action.carrierServiceId.toLowerCase(),
                    fallbackServiceIds: chosen.action.fallbackServiceIds.map(
                      (id) => id.toLowerCase(),
                    ),
                  }
                : chosen.action,
          }
        : null;
    const carrierServices: SimulationResult['carrierServices'] =
      match && 'carrierServiceId' in match.action
        ? await this.simulationCarriers(actor, warehouseId, [
            match.action.carrierServiceId,
            ...match.action.fallbackServiceIds,
          ])
        : [];
    let allocation: SimulationResult['allocation'];
    let carrierQuote: SimulationResult['carrierQuote'];
    if (request.projection !== undefined) {
      const projection = request.projection;
      if (request.kind === 'ALLOCATION') {
        const items = projection['items'];
        const count = Array.isArray(items)
          ? items.reduce((sum: number, item: unknown) => {
              if (
                !item ||
                typeof item !== 'object' ||
                !('qty' in item) ||
                typeof item.qty !== 'number'
              )
                return NaN;
              return sum + item.qty;
            }, 0)
          : NaN;
        if (
          (request.sample['provinceCode'] !== undefined &&
            request.sample['provinceCode'] !==
              projection['destinationProvince']) ||
          (request.sample['itemCount'] !== undefined &&
            request.sample['itemCount'] !== count)
        )
          invalidSimulationInput();
        if (
          request.sample['codAmountVnd'] !== undefined &&
          BigInt(simulationMoney(projection['codVnd'])) -
            BigInt(simulationMoney(projection['buyerFreightVnd'])) !==
            BigInt(simulationMoney(request.sample['codAmountVnd']))
        )
          invalidSimulationInput();
        if (
          request.sample['isCod'] !== undefined &&
          request.sample['isCod'] !==
            BigInt(simulationMoney(projection['codVnd'])) >
              BigInt(simulationMoney(projection['buyerFreightVnd']))
        )
          invalidSimulationInput();
      } else if (request.sample['weightG'] !== undefined) {
        const measurements = projection['measurements'];
        if (
          !measurements ||
          typeof measurements !== 'object' ||
          !('weightGram' in measurements) ||
          measurements.weightGram !== request.sample['weightG']
        )
          invalidSimulationInput();
      }
      if (request.kind === 'ALLOCATION') {
        if (!this.allocationSimulation)
          throw ruleError('DEPENDENCY_UNAVAILABLE');
        const value = this.allocationSimulation.preview(
          request.projection,
          match && 'strategy' in match.action
            ? match.action.strategy
            : 'NEAREST_WAREHOUSE',
        );
        if (match) allocation = value;
      } else {
        if (!this.carrierSimulation) throw ruleError('DEPENDENCY_UNAVAILABLE');
        const value = this.carrierSimulation.preview(
          request.projection,
          match
            ? carrierServices.map((row) => row.id)
            : (Array.isArray(projection['tariffs'])
                ? projection['tariffs']
                : []
              ).flatMap((row: unknown) =>
                row &&
                typeof row === 'object' &&
                'serviceId' in row &&
                typeof row.serviceId === 'string'
                  ? [row.serviceId.toLowerCase()]
                  : [],
              ),
        );
        if (match) carrierQuote = value;
      }
    }
    return {
      kind: request.kind,
      mode: request.candidate ? 'SAVED_VERSION' : 'PUBLISHED',
      match,
      trace,
      carrierServices,
      ...(allocation ? { allocation } : {}),
      ...(carrierQuote ? { carrierQuote } : {}),
      pending:
        match && !allocation && !carrierQuote
          ? [
              request.kind === 'ALLOCATION'
                ? 'ALLOCATION_PREVIEW'
                : 'CARRIER_QUOTE',
            ]
          : [],
    };
  }

  private async simulationCarriers(
    actor: AuthzPrincipal,
    warehouseId: string | null,
    ids: readonly string[],
  ): Promise<SimulationResult['carrierServices']> {
    if (!this.targets) throw ruleError('DEPENDENCY_UNAVAILABLE');
    if (new Set(ids).size !== ids.length)
      throw ruleError('INVALID_CONFIGURATION');
    if (
      !(await this.targets.verify({
        platformUserId: actor.userId,
        warehouseId,
        referencedWarehouseIds: [],
        carrierServiceIds: ids,
      }))
    )
      throw ruleError('INVALID_DEPENDENCY');
    const names = new Map<string, string>();
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let pageNo = 0; pageNo < 5; pageNo++) {
      const page = await this.targets.list({
        platformUserId: actor.userId,
        kind: 'CARRIER_SERVICE',
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      for (const item of page.items)
        if (ids.includes(item.id)) names.set(item.id, item.name);
      if (ids.every((id) => names.has(id)))
        return ids.map((id, index) => ({
          id,
          name: names.get(id) ?? '',
          role: index === 0 ? 'PRIMARY' : 'FALLBACK',
        }));
      if (!page.pagination.hasNext) break;
      const next = page.pagination.nextCursor;
      if (!next || seen.has(next)) break;
      seen.add(next);
      cursor = next;
    }
    throw ruleError('DEPENDENCY_UNAVAILABLE');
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

function currentDefinition(rule: RuleRecord): RuleDefinition {
  return {
    name: rule.name,
    kind: rule.kind,
    warehouseId: rule.warehouseId,
    exceptionTenantId: rule.exceptionTenantId,
    priority: rule.priority,
    condition: rule.condition,
    action: rule.action,
  };
}
