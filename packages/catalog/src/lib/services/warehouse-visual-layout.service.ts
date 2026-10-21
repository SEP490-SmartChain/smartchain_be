import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';

import {
  canonicalVisualPlan,
  validateVisualPlan,
} from '../domain/warehouse-visual-layout';
import {
  SaveVisualLayoutDto,
  VisualPlanDto,
  type VisualLayoutResponseDto,
} from '../dto/warehouse-visual-layout.dto';
import { layoutError } from '../domain/warehouse-layout.error';

@Injectable()
export class WarehouseVisualLayoutService {
  constructor(private readonly db: PrismaService) {}

  private response(
    row: { revision: number; plan: Prisma.JsonValue; createdAt: Date } | null,
  ): VisualLayoutResponseDto {
    return row
      ? {
          revision: row.revision,
          plan: row.plan as unknown as VisualPlanDto,
          savedAt: row.createdAt,
        }
      : { revision: 0, plan: null, savedAt: null };
  }

  async read(
    context: OrcaDatabaseContext,
    warehouseId: string,
  ): Promise<VisualLayoutResponseDto> {
    return this.db.withOrcaActor({ ...context, warehouseId }, async (tx) => {
      const warehouse = await tx.warehouse.findFirst({
        where: { id: warehouseId, ownershipScope: 'PLATFORM', deletedAt: null },
        select: { id: true },
      });
      if (!warehouse) throw layoutError('NOT_FOUND');
      return this.response(
        await tx.warehouseVisualLayout.findFirst({
          where: { warehouseId },
          orderBy: { revision: 'desc' },
        }),
      );
    });
  }

  async save(
    context: OrcaDatabaseContext,
    warehouseId: string,
    input: SaveVisualLayoutDto,
  ): Promise<VisualLayoutResponseDto> {
    if (context.actorScope !== 'PLATFORM') throw layoutError('NOT_FOUND');
    return this.db.withOrcaActor({ ...context, warehouseId }, async (tx) => {
      // A namespaced transaction lock serializes revisions without updating warehouse metadata.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`warehouse-visual:${warehouseId}`}, 0))::text`;
      const warehouse = await tx.warehouse.findFirst({
        where: { id: warehouseId, ownershipScope: 'PLATFORM', deletedAt: null },
        select: { status: true },
      });
      if (!warehouse) throw layoutError('NOT_FOUND');
      if (warehouse.status !== 'ACTIVE') throw layoutError('IN_USE');
      const current = await tx.warehouseVisualLayout.findFirst({
        where: { warehouseId },
        orderBy: { revision: 'desc' },
      });
      const revision = current?.revision ?? 0;
      const plan = JSON.parse(
        canonicalVisualPlan(input.plan),
      ) as Prisma.InputJsonObject;
      if (input.expectedRevision !== revision) {
        // Retrying the same successful save after a lost response returns that revision.
        if (
          current &&
          input.expectedRevision === revision - 1 &&
          JSON.stringify(plan) ===
            canonicalVisualPlan(current.plan as unknown as VisualPlanDto)
        )
          return this.response(current);
        throw layoutError('STALE');
      }
      const zones = await tx.warehouseZone.count({
        where: {
          warehouseId,
          id: { in: input.plan.zones.map((zone) => zone.zoneId) },
        },
      });
      const bins = await tx.binLocation.findMany({
        where: {
          warehouseId,
          id: { in: input.plan.bins.map((bin) => bin.binId) },
        },
        select: { id: true, zoneId: true },
      });
      if (
        zones !== input.plan.zones.length ||
        bins.length !== input.plan.bins.length
      )
        throw layoutError('INVALID');
      validateVisualPlan(input.plan, bins);
      if (
        current &&
        JSON.stringify(plan) ===
          canonicalVisualPlan(current.plan as unknown as VisualPlanDto)
      )
        return this.response(current);
      return this.response(
        await tx.warehouseVisualLayout.create({
          data: {
            warehouseId,
            revision: revision + 1,
            plan,
            createdByPlatformUserId: context.platformUserId,
          },
        }),
      );
    });
  }
}
