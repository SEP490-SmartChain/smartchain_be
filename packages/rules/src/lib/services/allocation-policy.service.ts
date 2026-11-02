import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  AllocationPolicyPort,
  type AllocationPolicyResult,
  ApplicationError,
} from '@orca/shared';
import { RuleEngine } from './rule-engine.service';
import { parseRuleDefinition } from '../domain/rule-configuration';
import { parseRuleSnapshots } from '../domain/rule-snapshot';

@Injectable()
export class AllocationPolicyService extends AllocationPolicyPort {
  constructor(private readonly engine: RuleEngine) {
    super();
  }
  override async evaluate(
    tx: Prisma.TransactionClient,
    facts: Parameters<AllocationPolicyPort['evaluate']>[1],
  ): Promise<AllocationPolicyResult> {
    const rows = await tx.routingRule.findMany({
      where: {
        ownershipScope: 'PLATFORM',
        tenantId: null,
        kind: 'ALLOCATION',
        isActive: true,
        deletedAt: null,
        publishedVersion: { not: null },
        AND: [
          { OR: [{ warehouseId: null }, { warehouseId: facts.warehouseId }] },
          {
            OR: [
              { exceptionTenantId: null },
              { exceptionTenantId: facts.tenantId },
            ],
          },
        ],
      },
      orderBy: { id: 'asc' },
    });
    const rules = [];
    for (const row of rows) {
      if (row.publishedVersion === null) continue;
      const version = await tx.routingRuleVersion.findFirst({
        where: { ruleId: row.id, version: row.publishedVersion },
        select: { snapshot: true },
      });
      const snapshot = version?.snapshot;
      if (
        !snapshot ||
        typeof snapshot !== 'object' ||
        Array.isArray(snapshot) ||
        !('definition' in snapshot)
      )
        throw new ApplicationError({
          category: 'BUSINESS_RULE',
          code: 'RULE.INVALID_CONFIGURATION',
          message: 'Published allocation policy is invalid.',
        });
      const definition = parseRuleDefinition(snapshot.definition);
      rules.push(
        ...parseRuleSnapshots([
          {
            id: row.id,
            version: row.publishedVersion,
            kind: definition.kind,
            priority: definition.priority,
            isEnabled: true,
            exceptionTenantId: definition.exceptionTenantId,
            condition: definition.condition,
            action: definition.action,
          },
        ]),
      );
    }
    const result = this.engine.evaluate('ALLOCATION', { ...facts, rules });
    const strategy = result?.action['strategy'] ?? 'NEAREST_WAREHOUSE';
    if (
      strategy !== 'NEAREST_WAREHOUSE' &&
      strategy !== 'EXPIRY_FIRST' &&
      strategy !== 'TOTAL_COST'
    )
      throw new ApplicationError({
        category: 'BUSINESS_RULE',
        code: 'RULE.INVALID_CONFIGURATION',
        message: 'Unsupported allocation strategy.',
      });
    return {
      strategy,
      ruleId: result?.ruleId ?? null,
      ruleVersion: result?.ruleVersion ?? null,
    };
  }
}
