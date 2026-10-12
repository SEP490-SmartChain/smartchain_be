import { Injectable } from '@nestjs/common';
import { PrismaService } from '@smartchain/db';
import {
  RoutingTargetDirectory,
  type RoutingTargetKind,
  type RoutingTargetOption,
  type CursorPaginatedData,
} from '@smartchain/shared';

@Injectable()
export class CatalogRoutingTargetDirectory extends RoutingTargetDirectory {
  constructor(private readonly db: PrismaService) {
    super();
  }

  override list(input: {
    readonly platformUserId: string;
    readonly kind: RoutingTargetKind;
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<CursorPaginatedData<RoutingTargetOption>> {
    return this.db.withOrcaActor(
      {
        actorScope: 'PLATFORM',
        platformUserId: input.platformUserId,
        action: 'warehouse.read',
      },
      async (tx) => {
        const paging = {
          take: input.limit + 1,
          orderBy: [{ name: 'asc' as const }, { id: 'asc' as const }],
          ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        };
        const rows =
          input.kind === 'WAREHOUSE'
            ? await tx.warehouse.findMany({
                ...paging,
                where: {
                  tenantId: null,
                  ownershipScope: 'PLATFORM',
                  deletedAt: null,
                  status: 'ACTIVE',
                },
                select: { id: true, name: true },
              })
            : await tx.carrierService.findMany({
                ...paging,
                where: {
                  isActive: true,
                  deletedAt: null,
                  carrier: { isActive: true, deletedAt: null },
                },
                select: { id: true, name: true },
              });
        const items = rows.slice(0, input.limit);
        return {
          items,
          pagination: {
            limit: input.limit,
            hasNext: rows.length > input.limit,
            nextCursor:
              rows.length > input.limit ? (items.at(-1)?.id ?? null) : null,
          },
        };
      },
    );
  }

  override async verify(input: {
    readonly platformUserId: string;
    readonly warehouseId: string | null;
    readonly referencedWarehouseIds: readonly string[];
    readonly carrierServiceIds: readonly string[];
  }): Promise<boolean> {
    return this.db.withOrcaActor(
      {
        actorScope: 'PLATFORM',
        platformUserId: input.platformUserId,
        action: 'warehouse.read',
      },
      async (tx) => {
        const warehouseIds = [
          ...new Set([
            ...(input.warehouseId ? [input.warehouseId] : []),
            ...input.referencedWarehouseIds,
          ]),
        ];
        if (warehouseIds.length > 0) {
          const warehouses = await tx.warehouse.findMany({
            where: {
              id: { in: warehouseIds },
              tenantId: null,
              ownershipScope: 'PLATFORM',
              deletedAt: null,
              status: 'ACTIVE',
            },
            select: { id: true },
          });
          if (warehouses.length !== warehouseIds.length) return false;
        }
        if (input.carrierServiceIds.length === 0) return true;
        const services = await tx.carrierService.findMany({
          where: {
            id: { in: [...input.carrierServiceIds] },
            isActive: true,
            deletedAt: null,
            carrier: { isActive: true, deletedAt: null },
          },
          select: { id: true },
        });
        return services.length === input.carrierServiceIds.length;
      },
    );
  }
}
