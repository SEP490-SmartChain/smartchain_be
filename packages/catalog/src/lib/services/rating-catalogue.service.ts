import { Injectable } from '@nestjs/common';

import {
  PrismaService,
  type OrcaPlatformRlsContext,
  type OrcaSystemRlsContext,
  type OrcaRlsAction,
} from '@orca/db';
import { ApplicationError } from '@orca/shared';

/** Narrow catalogue read model for rating; never returns accounts or credentials. */
@Injectable()
export class RatingCatalogueService {
  constructor(private readonly db: PrismaService) {}
  private scope(
    context: OrcaPlatformRlsContext | OrcaSystemRlsContext,
    action: OrcaRlsAction,
    warehouseId?: string,
  ) {
    if (context.actorScope === 'SYSTEM') {
      if (
        context.systemJob !== 'dispatch_booking' ||
        !context.jobId ||
        !context.tenantId
      )
        throw new ApplicationError({
          category: 'AUTHORIZATION',
          code: 'RATING.INVALID_WORKER_SCOPE',
          message: 'A packing-scoped dispatch worker is required.',
        });
      return { ...context, action: 'shipment.read' as const };
    }
    return { ...context, action, ...(warehouseId ? { warehouseId } : {}) };
  }
  services(context: OrcaPlatformRlsContext | OrcaSystemRlsContext) {
    return this.db.withOrcaContext(this.scope(context, 'carrier.read'), (tx) =>
      tx.carrierService.findMany({
        where: {
          isActive: true,
          deletedAt: null,
          carrier: { isActive: true, deletedAt: null },
        },
        select: {
          id: true,
          carrierId: true,
          code: true,
          name: true,
          volumetricDivisor: true,
          maxWeightG: true,
          maxLengthCm: true,
          maxWidthCm: true,
          maxHeightCm: true,
          maxDimensionSumCm: true,
          carrier: {
            select: {
              name: true,
              code: true,
              monthlyPurchaseVolumeCount: true,
            },
          },
        },
        orderBy: { id: 'asc' },
      }),
    );
  }
  zones(
    context: OrcaPlatformRlsContext | OrcaSystemRlsContext,
    fromProvince: string,
    toProvince: string,
  ) {
    return this.db.withOrcaContext(this.scope(context, 'carrier.read'), (tx) =>
      tx.carrierZone.findMany({
        where: { fromProvince, toProvince },
        select: { carrierId: true, zone: true },
      }),
    );
  }
  /** Zone codes an admin configured for the carrier; purchase cards must pick one. */
  async zoneCodes(
    context: OrcaPlatformRlsContext,
    carrierId: string,
  ): Promise<string[]> {
    const rows = await this.db.withOrcaContext(
      this.scope(context, 'carrier.read'),
      (tx) =>
        tx.carrierZone.findMany({
          where: { carrierId },
          distinct: ['zone'],
          select: { zone: true },
        }),
    );
    return rows.map((row) => row.zone);
  }
  async origin(
    context: OrcaPlatformRlsContext | OrcaSystemRlsContext,
    id: string,
  ) {
    return this.db.withOrcaContext(
      this.scope(context, 'warehouse.read', id),
      async (tx) => {
        const row = await tx.warehouse.findFirst({
          where: {
            id,
            tenantId: null,
            ownershipScope: 'PLATFORM',
            deletedAt: null,
          },
          select: { id: true, provinceCode: true, region: true },
        });
        if (!row)
          throw new ApplicationError({
            category: 'NOT_FOUND',
            code: 'RATING.WAREHOUSE_NOT_FOUND',
            message: 'The origin warehouse is unavailable.',
          });
        return row;
      },
    );
  }
}
