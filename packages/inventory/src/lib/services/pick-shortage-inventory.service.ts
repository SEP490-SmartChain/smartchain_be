import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { OrcaPlatformRlsContext } from '@orca/db';
import { inventoryError } from '../domain/inventory-operation.errors';

/** P3 owns the blind spot-count snapshot. Pending evidence blocks this source without changing physical counters. */
@Injectable()
export class PickShortageInventoryService {
  async request(
    shortageId: string,
    context: OrcaPlatformRlsContext & { warehouseId: string },
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    const [actor] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT current_setting('app.actor_scope',true)='PLATFORM' AND current_setting('app.orca_action',true)='inventory.update' AND current_setting('app.platform_user',true)=${context.platformUserId} AND current_setting('app.warehouse',true)=${context.warehouseId} AND public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) AND public.orca_warehouse_allowed(${context.warehouseId}::uuid) AS allowed`;
    if (!actor?.allowed)
      throw inventoryError(
        'FORBIDDEN',
        'Assigned Staff shortage context is required.',
      );
    const shortage = await tx.operationalException.findFirst({
      where: {
        id: shortageId,
        warehouseId: context.warehouseId,
        aggregateType: 'pick_line',
        reasonCode: 'PICK_SHORT',
        status: 'OPEN',
      },
    });
    const evidence = shortage?.evidenceRefs;
    if (
      !shortage?.tenantId ||
      !evidence ||
      typeof evidence !== 'object' ||
      Array.isArray(evidence) ||
      typeof evidence['spotCountId'] !== 'string' ||
      !/^[a-f0-9-]{36}$/i.test(evidence['spotCountId']) ||
      evidence['actorId'] !== context.platformUserId
    )
      throw inventoryError(
        'INVALID_SOURCE',
        'Committed short-pick evidence is required.',
      );
    const line = await tx.fulfillmentItemLot.findFirst({
      where: {
        id: shortage.aggregateId,
        tenantId: shortage.tenantId,
        warehouseId: context.warehouseId,
        orcaPickWave: { assignedToPlatformUserId: context.platformUserId },
      },
      select: {
        id: true,
        binId: true,
        stockId: true,
        productId: true,
        lotId: true,
      },
    });
    if (!line)
      throw inventoryError('FORBIDDEN', 'Current pick assignment is required.');
    if (
      await tx.cycleCount.count({
        where: {
          id: evidence['spotCountId'],
          warehouseId: context.warehouseId,
          movementCutoffRef: `pick-short:${shortage.id}`,
        },
      })
    )
      return;
    await tx.$queryRaw`SELECT id FROM bin_locations WHERE id=${line.binId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM inventory_stocks WHERE id=${line.stockId}::uuid AND tenant_id=${shortage.tenantId}::uuid FOR UPDATE`;
    const stock = await tx.inventoryStock.findFirstOrThrow({
      where: {
        id: line.stockId,
        tenantId: shortage.tenantId,
        warehouseId: context.warehouseId,
      },
    });
    await tx.cycleCount.create({
      data: {
        id: evidence['spotCountId'],
        warehouseId: context.warehouseId,
        status: 'PLANNED',
        snapshotAt: new Date(),
        movementCutoffRef: `pick-short:${shortage.id}`,
        assignedToPlatformUserId: context.platformUserId,
      },
    });
    await tx.cycleCountLine.create({
      data: {
        id: randomUUID(),
        cycleCountId: evidence['spotCountId'],
        tenantId: shortage.tenantId,
        warehouseId: context.warehouseId,
        stockId: stock.id,
        expectedQty: stock.onHandQty,
        reviewStatus: 'PENDING',
      },
    });
  }
}
