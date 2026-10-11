import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { Prisma, type RoutingRule } from '@prisma/client';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/library';
import { PrismaService } from '@smartchain/db';
import type { CursorPaginatedData } from '@smartchain/shared';

import {
  parseRuleDefinition,
  ruleError,
  type RuleDefinition,
  type RuleRecord,
  type RuleVersion,
} from '../domain/rule-configuration';
import {
  isDataObject,
  MAX_RULES,
  parseRuleSnapshots,
} from '../domain/rule-snapshot';
import type {
  RoutingRuleSnapshot,
  RuleType,
} from '../domain/rule-engine.types';
import {
  RuleConfigurationRepository,
  type RuleChange,
  type RuleContext,
} from '../ports/rule-configuration.repository';

const platformRules = {
  tenantId: null,
  ownershipScope: 'PLATFORM' as const,
  deletedAt: null,
};

function json(value: unknown): Prisma.InputJsonValue {
  // Definitions were validated and cloned at the service boundary.
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function definition(row: RoutingRule): RuleDefinition {
  return parseRuleDefinition({
    name: row.name,
    kind: row.kind,
    warehouseId: row.warehouseId,
    exceptionTenantId: row.exceptionTenantId,
    priority: row.priority,
    condition: row.condition,
    action: row.action,
  });
}

function record(row: RoutingRule): RuleRecord {
  return {
    ...definition(row),
    id: row.id,
    version: row.currentVersion,
    publishedVersion: row.publishedVersion,
    isEnabled: row.isActive && row.publishedVersion !== null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function versionDefinition(snapshot: unknown): RuleDefinition {
  if (!isDataObject(snapshot)) throw ruleError('INVALID_CONFIGURATION');
  return parseRuleDefinition(snapshot.definition);
}

@Injectable()
export class PrismaRuleConfigurationRepository extends RuleConfigurationRepository {
  constructor(private readonly db: PrismaService) {
    super();
  }

  override list(
    context: RuleContext,
    query: { kind?: RuleType; cursor?: string; limit: number },
  ): Promise<CursorPaginatedData<RuleRecord>> {
    return this.db.withOrcaActor(
      { ...context, action: 'rule.read' },
      async (tx) => {
        const rows = await tx.routingRule.findMany({
          where: {
            ...platformRules,
            ...(query.kind ? { kind: query.kind } : {}),
          },
          orderBy: [{ priority: 'asc' }, { id: 'asc' }],
          take: query.limit + 1,
          ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const items = rows.slice(0, query.limit);
        return {
          items: items.map(record),
          pagination: {
            limit: query.limit,
            hasNext: rows.length > query.limit,
            nextCursor:
              rows.length > query.limit ? (items.at(-1)?.id ?? null) : null,
          },
        };
      },
    );
  }

  override get(context: RuleContext, id: string): Promise<RuleRecord> {
    return this.db.withOrcaActor(
      { ...context, action: 'rule.read' },
      async (tx) => record(await this.find(tx, id)),
    );
  }

  override history(
    context: RuleContext,
    id: string,
    query: { cursor?: string; limit: number },
  ): Promise<CursorPaginatedData<RuleVersion>> {
    return this.db.withOrcaActor(
      { ...context, action: 'rule.read' },
      async (tx) => {
        await this.find(tx, id); // History has no warehouse column: authorize its parent before reading versions.
        const rows = await tx.routingRuleVersion.findMany({
          where: { ruleId: id, tenantId: null, ownershipScope: 'PLATFORM' },
          orderBy: { version: 'desc' },
          take: query.limit + 1,
          ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, query.limit);
        const items = page.map((row): RuleVersion => {
          if (
            !isDataObject(row.snapshot) ||
            typeof row.snapshot.operation !== 'string' ||
            ![
              'CREATE',
              'EDIT',
              'PUBLISH',
              'DISABLE',
              'ROLLBACK',
              'DELETE',
              'REORDER',
            ].includes(row.snapshot.operation) ||
            typeof row.snapshot.reason !== 'string' ||
            !row.createdByPlatformUserId
          )
            throw ruleError('INVALID_CONFIGURATION');
          return {
            version: row.version,
            definition: versionDefinition(row.snapshot),
            operation: row.snapshot.operation as RuleVersion['operation'],
            reason: row.snapshot.reason,
            createdBy: row.createdByPlatformUserId,
            createdAt: row.createdAt.toISOString(),
          };
        });
        return {
          items,
          pagination: {
            limit: query.limit,
            hasNext: rows.length > query.limit,
            nextCursor:
              rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
          },
        };
      },
    );
  }

  override create(
    context: RuleContext,
    input: RuleDefinition,
    reason: string,
    operationKey = randomUUID(),
  ): Promise<RuleRecord> {
    return this.mapConstraint(async () => {
      try {
        return await this.db.withOrcaActor(
          { ...context, action: 'rule.create' },
          async (tx) => {
            const existing = await this.creationRetry(
              tx,
              context,
              operationKey,
              input,
              reason,
            );
            if (existing) return existing;
            const row = await tx.routingRule.create({
              data: {
                id: operationKey,
                tenantId: null,
                ownershipScope: 'PLATFORM',
                ...input,
                condition: json(input.condition),
                action: json(input.action),
                currentVersion: 1,
                isActive: false,
                publishedVersion: null,
                stopOnMatch: true,
              },
            });
            await this.append(tx, context, row, 'CREATE', reason, null);
            return record(row);
          },
        );
      } catch (cause) {
        if (
          !(cause instanceof PrismaClientKnownRequestError) ||
          cause.code !== 'P2002'
        )
          throw cause;
        // A concurrent duplicate may have committed while this transaction waited on its unique ID.
        return this.db.withOrcaActor(
          { ...context, action: 'rule.read' },
          async (tx) => {
            const existing = await this.creationRetry(
              tx,
              context,
              operationKey,
              input,
              reason,
            );
            if (!existing) throw ruleError('IDEMPOTENCY_CONFLICT');
            return existing;
          },
        );
      }
    });
  }

  private async creationRetry(
    tx: Prisma.TransactionClient,
    context: RuleContext,
    id: string,
    input: RuleDefinition,
    reason: string,
  ): Promise<RuleRecord | null> {
    const existing = await tx.routingRule.findFirst({
      where: { id, tenantId: null, ownershipScope: 'PLATFORM' },
    });
    if (!existing) return null;
    const first = await tx.routingRuleVersion.findFirst({
      where: {
        ruleId: id,
        version: 1,
        tenantId: null,
        ownershipScope: 'PLATFORM',
      },
    });
    if (
      existing.deletedAt ||
      !first ||
      !isDataObject(first.snapshot) ||
      first.createdByPlatformUserId !== context.platformUserId ||
      first.snapshot.operation !== 'CREATE' ||
      first.snapshot.reason !== reason ||
      JSON.stringify(versionDefinition(first.snapshot)) !==
        JSON.stringify(input)
    )
      throw ruleError('IDEMPOTENCY_CONFLICT');
    return record(existing);
  }

  override change(
    context: RuleContext,
    id: string,
    expectedVersion: number,
    change: RuleChange,
    reason: string,
  ): Promise<RuleRecord> {
    return this.mapConstraint(() =>
      this.db.withOrcaActor(
        { ...context, action: 'rule.update' },
        async (tx) => {
          const before = await this.find(tx, id);
          if (before.currentVersion !== expectedVersion)
            throw ruleError('STALE_VERSION');
          let next =
            change.operation === 'EDIT'
              ? change.definition
              : definition(before);
          if (change.operation === 'ROLLBACK') {
            const target = await tx.routingRuleVersion.findFirst({
              where: {
                ruleId: id,
                version: change.targetVersion,
                tenantId: null,
                ownershipScope: 'PLATFORM',
              },
            });
            if (!target) throw ruleError('NOT_FOUND');
            next = versionDefinition(target.snapshot);
          }
          if (
            next.kind !== before.kind ||
            next.warehouseId !== before.warehouseId
          )
            throw ruleError('INVALID_CONFIGURATION');
          const published =
            change.operation === 'PUBLISH' || change.operation === 'ROLLBACK';
          const disabled =
            change.operation === 'DISABLE' || change.operation === 'DELETE';
          const currentVersion = before.currentVersion + 1;
          const count = await tx.routingRule.updateMany({
            where: { ...platformRules, id, currentVersion: expectedVersion },
            data: {
              ...next,
              condition: json(next.condition),
              action: json(next.action),
              currentVersion,
              ...(published
                ? { isActive: true, publishedVersion: currentVersion }
                : {}),
              ...(disabled ? { isActive: false, publishedVersion: null } : {}),
              ...(change.operation === 'DELETE'
                ? { deletedAt: new Date() }
                : {}),
            },
          });
          if (count.count !== 1) throw ruleError('STALE_VERSION');
          const after = await tx.routingRule.findFirst({
            where: { id, tenantId: null, ownershipScope: 'PLATFORM' },
          });
          if (!after) throw ruleError('NOT_FOUND');
          await this.append(
            tx,
            context,
            after,
            change.operation,
            reason,
            record(before),
          );
          return record(after);
        },
      ),
    );
  }

  override reorder(
    context: RuleContext,
    entries: readonly {
      id: string;
      expectedVersion: number;
      priority: number;
    }[],
    reason: string,
  ): Promise<readonly RuleRecord[]> {
    return this.mapConstraint(() =>
      this.db.withOrcaActor(
        { ...context, action: 'rule.update' },
        async (tx) => {
          const results: RuleRecord[] = [];
          let kind: RuleType | undefined;
          // Stable lock order prevents two drag-and-drop requests locking the same rows in opposite order.
          for (const input of [...entries].sort((a, b) =>
            a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
          )) {
            await PrismaService.applyOrcaContext(tx, {
              ...context,
              action: 'rule.update',
            });
            const before = await this.find(tx, input.id);
            if (kind && before.kind !== kind)
              throw ruleError('INVALID_CONFIGURATION');
            kind = before.kind;
            if (before.currentVersion !== input.expectedVersion)
              throw ruleError('STALE_VERSION');
            if (before.priority === input.priority) {
              results.push(record(before));
              continue;
            }
            const updated = await tx.routingRule.updateMany({
              where: {
                ...platformRules,
                id: input.id,
                currentVersion: input.expectedVersion,
              },
              data: {
                priority: input.priority,
                currentVersion: { increment: 1 },
              },
            });
            if (updated.count !== 1) throw ruleError('STALE_VERSION');
            const after = await this.find(tx, input.id);
            await this.append(
              tx,
              context,
              after,
              'REORDER',
              reason,
              record(before),
            );
            results.push(record(after));
          }
          return entries.map((entry) => {
            const found = results.find((item) => item.id === entry.id);
            if (!found) throw ruleError('NOT_FOUND');
            return found;
          });
        },
      ),
    );
  }

  override effective(
    context: RuleContext,
    kind: RuleType,
  ): Promise<readonly { id: string; version: number }[]> {
    return this.db.withOrcaActor(
      { ...context, action: 'rule.read' },
      async (tx) => {
        const rows = await tx.routingRule.findMany({
          where: {
            ...platformRules,
            kind,
            isActive: true,
            publishedVersion: { not: null },
          },
          select: { id: true, publishedVersion: true },
          take: MAX_RULES + 1,
          orderBy: { id: 'asc' },
        });
        if (rows.length > MAX_RULES) throw ruleError('INVALID_CONFIGURATION');
        return rows.map((row) => {
          if (!row.publishedVersion) throw ruleError('INVALID_CONFIGURATION');
          return { id: row.id, version: row.publishedVersion };
        });
      },
    );
  }

  override published(
    context: RuleContext,
    id: string,
    version: number,
  ): Promise<RoutingRuleSnapshot> {
    return this.db.withOrcaActor(
      { ...context, action: 'rule.read' },
      async (tx) => {
        await this.find(tx, id);
        const row = await tx.routingRuleVersion.findFirst({
          where: {
            ruleId: id,
            version,
            tenantId: null,
            ownershipScope: 'PLATFORM',
          },
        });
        if (!row) throw ruleError('NOT_FOUND');
        const config = versionDefinition(row.snapshot);
        const [snapshot] = parseRuleSnapshots([
          {
            id,
            version,
            kind: config.kind,
            priority: config.priority,
            exceptionTenantId: config.exceptionTenantId,
            isEnabled: true,
            condition: config.condition,
            action: config.action,
          },
        ]);
        if (!snapshot) throw ruleError('INVALID_CONFIGURATION');
        return snapshot;
      },
    );
  }

  private async find(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<RoutingRule> {
    const row = await tx.routingRule.findFirst({
      where: { ...platformRules, id },
    });
    if (!row) throw ruleError('NOT_FOUND');
    return row;
  }

  override definitionAt(
    context: RuleContext,
    id: string,
    version: number,
  ): Promise<RuleDefinition> {
    return this.db.withOrcaActor(
      { ...context, action: 'rule.read' },
      async (tx) => {
        await this.find(tx, id);
        const row = await tx.routingRuleVersion.findFirst({
          where: {
            ruleId: id,
            version,
            tenantId: null,
            ownershipScope: 'PLATFORM',
          },
        });
        if (!row) throw ruleError('NOT_FOUND');
        return versionDefinition(row.snapshot);
      },
    );
  }

  private async append(
    tx: Prisma.TransactionClient,
    context: RuleContext,
    row: RoutingRule,
    operation: RuleVersion['operation'],
    reason: string,
    before: RuleRecord | null,
  ): Promise<void> {
    await PrismaService.applyOrcaContext(tx, {
      ...context,
      action: 'rule.create',
    });
    await tx.routingRuleVersion.create({
      data: {
        tenantId: null,
        ownershipScope: 'PLATFORM',
        ruleId: row.id,
        version: row.currentVersion,
        snapshot: json({
          definition: definition(row),
          operation,
          reason,
          publishedVersion: row.publishedVersion,
          isEnabled: row.isActive,
        }),
        createdBy: null,
        createdByPlatformUserId: context.platformUserId,
      },
    });
    await tx.outboxEvent.createMany({
      data: {
        id: randomUUID(),
        tenantId: null,
        ownerScope: 'PLATFORM',
        warehouseId: row.warehouseId,
        aggregateType: 'RoutingRule',
        aggregateId: row.id,
        type: 'rules.configuration_changed',
        payload: json({
          actorId: context.platformUserId,
          reason,
          operation,
          before,
          after: record(row),
        }),
      },
    });
  }

  private async mapConstraint<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (cause) {
      if (
        cause instanceof PrismaClientKnownRequestError &&
        cause.code === 'P2003'
      )
        throw ruleError('INVALID_DEPENDENCY');
      if (
        cause instanceof PrismaClientKnownRequestError &&
        (cause.code === 'P2002' || cause.code === 'P2034')
      )
        throw ruleError('STALE_VERSION');
      throw cause;
    }
  }
}
