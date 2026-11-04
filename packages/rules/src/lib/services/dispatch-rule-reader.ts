import { Injectable } from '@nestjs/common';
import { PrismaService, type OrcaSystemRlsContext } from '@orca/db';
import { ApplicationError } from '@orca/shared';
import {
  parseRuleDefinition,
} from '../domain/rule-configuration';
import { parseRuleSnapshots } from '../domain/rule-snapshot';
import type { RoutingRuleSnapshot } from '../domain/rule-engine.types';

@Injectable()
export class DispatchRuleReader {
  constructor(private readonly db: PrismaService) {}
  async effective(
    context: OrcaSystemRlsContext,
    warehouseId: string,
  ): Promise<readonly RoutingRuleSnapshot[]> {
    if (
      context.systemJob !== 'dispatch_booking' ||
      !context.jobId ||
      !context.tenantId
    )
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'RULE.INVALID_WORKER_SCOPE',
        message: 'A packing-scoped dispatch worker is required.',
      });
    return this.db.withOrcaContext(
      { ...context, action: 'shipment.read' },
      async (tx) => {
        const rules = await tx.routingRule.findMany({
          where: {
            tenantId: null,
            ownershipScope: 'PLATFORM',
            kind: 'CARRIER',
            isActive: true,
            deletedAt: null,
            publishedVersion: { not: null },
            AND: [
              { OR: [{ warehouseId: null }, { warehouseId }] },
              {
                OR: [
                  { exceptionTenantId: null },
                  { exceptionTenantId: context.tenantId },
                ],
              },
            ],
          },
          select: { id: true, publishedVersion: true },
        });
        const snapshots: RoutingRuleSnapshot[] = [];
        for (const rule of rules) {
          if (rule.publishedVersion === null) continue;
          const version = await tx.routingRuleVersion.findFirst({
            where: {
              ruleId: rule.id,
              version: rule.publishedVersion,
              tenantId: null,
              ownershipScope: 'PLATFORM',
            },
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
              message: 'Published carrier rule is invalid.',
            });
          const definition = parseRuleDefinition(snapshot.definition);
          snapshots.push(
            ...parseRuleSnapshots([
              {
                id: rule.id,
                version: rule.publishedVersion,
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
        return snapshots;
      },
    );
  }
}
