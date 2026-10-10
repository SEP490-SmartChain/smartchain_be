import { Injectable } from '@nestjs/common';

import { PrismaService } from '@smartchain/db';

import { InventoryClock } from '../adapters/inventory-clock';
import { InventoryFacade } from '../domain/inventory-facade.types';

export const RESERVATION_SWEEP_QUEUE = 'q.reservation.sweep';

@Injectable()
export class ReservationSweepService {
  constructor(
    private readonly db: PrismaService,
    private readonly facade: InventoryFacade,
    private readonly clock: InventoryClock,
  ) {}

  async sweep(): Promise<number> {
    // Discovery policy exposes only due, unassigned holds. Each write gets an exact reservation scope.
    const due = await this.db.withSystemJobContext(
      'reservation_sweep',
      'inventory.read',
      (tx) =>
        tx.inventoryReservation.findMany({
          where: {
            status: 'ACTIVE',
            assignedAt: null,
            consumedQty: 0,
            expiresAt: { lte: this.clock.now() },
            stockId: { not: null },
          },
          select: { id: true, tenantId: true, warehouseId: true },
          orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
          take: 100,
        }),
    );
    let released = 0;
    for (const row of due) {
      const result = await this.facade.release(
        {
          tenantId: row.tenantId,
          warehouseId: row.warehouseId,
          reservationId: row.id,
          reason: 'EXPIRED',
          operationKey: `ttl:${row.id}`,
        },
        {
          actorScope: 'SYSTEM',
          systemJob: 'reservation_sweep',
          jobId: row.id,
          tenantId: row.tenantId,
          action: 'inventory.update',
        },
      );
      if (result.length) released++;
    }
    return released;
  }
}
