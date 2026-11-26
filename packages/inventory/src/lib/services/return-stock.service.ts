import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma, type StockState } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { RealtimeEventBusPort } from '@orca/shared';
import { InventoryClock } from '../adapters/inventory-clock';
import { inventoryError } from '../domain/inventory-operation.errors';
import { matchesReturnStockScan } from '../domain/return-stock-scan';
import {
  assertWorkflowVersion,
  workflowJournal,
  workflowRole,
} from '../domain/workflow-command';
import { ReturnStockDto } from '../dto/return-workflow.dto';
import { PrismaInventoryFacade } from './prisma-inventory-facade';

/**
 * UC-109/110: the destination-bin scan is the physical confirmation; QC alone never recognizes
 * inventory. Product and original lot come from the reviewed line's provenance (BR-29).
 */
@Injectable()
export class ReturnStockService extends PrismaInventoryFacade {
  constructor(
    db: PrismaService,
    clock: InventoryClock,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {
    super(db, clock);
  }
  async confirm(id: string, input: ReturnStockDto, context: OrcaRlsContext) {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.action !== 'inventory.update' ||
      !context.warehouseId
    )
      throw inventoryError(
        'FORBIDDEN',
        'Assigned warehouse Staff is required.',
      );
    let stockMeta: { tenantId: string; warehouseId: string } | null = null;
    const result = await this.db.withOrcaContext(context, async (tx) => {
      await workflowRole(tx, context, ['WAREHOUSE_STAFF']);
      await tx.$queryRaw`SELECT id FROM return_orders WHERE id=${id}::uuid AND origin_warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
      const r = await tx.returnOrder.findFirst({
        where: { id, originWarehouseId: context.warehouseId },
      });
      if (!r) throw inventoryError('NOT_FOUND', 'Return unavailable.');
      stockMeta = { tenantId: r.tenantId, warehouseId: r.originWarehouseId };
      return workflowJournal(
        tx,
        context,
        r.tenantId,
        r.originWarehouseId,
        'return.stock',
        { ...input, id },
        async () => {
          assertWorkflowVersion(r.version, input.expectedVersion);
          const l = await tx.returnLine.findFirst({
            where: {
              id: input.lineId,
              returnOrderId: id,
              tenantId: r.tenantId,
            },
            include: {
              orcaFulfillmentItemLot: {
                include: { orcaLot: true, orcaProduct: true, orcaStock: true },
              },
            },
          });
          if (
            !l ||
            !r.arrivedAt ||
            !l.reviewedAt ||
            !l.reviewedByPlatformUserId ||
            !l.inspectedAt ||
            !l.evidenceKey ||
            l.receivedQty < 1 ||
            l.restockedQty + l.quarantinedQty + l.disposedQty > 0
          )
            throw inventoryError(
              'APPROVAL_REQUIRED',
              'An unposted Manager-reviewed line is required.',
            );
          const source = l.orcaFulfillmentItemLot;
          const [tariff] = await tx.$queryRaw<
            { ready: boolean }[]
          >`SELECT public.orca_return_handling_ready(${id}::uuid) AS ready`;
          if (!tariff?.ready)
            throw inventoryError(
              'RETURN_TARIFF_REQUIRED',
              'Configure the contracted return-handling tariff before physical posting.',
            );
          const command = {
            tenantId: r.tenantId,
            warehouseId: r.originWarehouseId,
            operationKey: `return-stock:${l.id}`,
          };
          await this.operation(
            'return',
            command,
            context,
            tx,
            async (client) => {
              const [bin] = await this.lockBins(client, r.originWarehouseId, [
                input.toBinId,
              ]);
              await client.$queryRaw`SELECT id FROM product_lots WHERE id=${source.lotId}::uuid AND tenant_id=${r.tenantId}::uuid FOR SHARE`;
              const lot = await client.productLot.findFirstOrThrow({
                where: { id: source.lotId, tenantId: r.tenantId },
              });
              const [date] = await client.$queryRaw<
                { today: string }[]
              >`SELECT (transaction_timestamp() AT TIME ZONE time_zone)::date::text AS today FROM warehouses WHERE id=${r.originWarehouseId}::uuid`;
              const expiresOn = lot.expiresOn?.toISOString().slice(0, 10);
              const eligible =
                ['SELLABLE', 'NEAR_EXPIRY'].includes(lot.status) &&
                source.orcaProduct.isActive &&
                !source.orcaProduct.deletedAt &&
                (!source.orcaProduct.trackExpiry ||
                  (!!expiresOn &&
                    !!date &&
                    Date.parse(expiresOn) > Date.parse(date.today) &&
                    Date.parse(expiresOn) >=
                      Date.parse(date.today) +
                        source.orcaProduct.minOutboundDays * 86400000));
              const state: StockState = input.destination;
              if (
                state === 'SELLABLE' &&
                (l.classification !== 'ACCEPTED' || !eligible)
              )
                throw inventoryError(
                  'LOT_NOT_ELIGIBLE',
                  'The reviewed classification and current original lot require quarantine.',
                );
              if (
                !bin ||
                bin.zoneType !==
                  (state === 'SELLABLE' ? 'STORAGE' : 'QUARANTINE')
              )
                throw inventoryError(
                  'INVALID_DESTINATION',
                  'Choose a compatible active storage or quarantine bin.',
                );
              const scan = await client.binLocation.findFirst({
                where: { id: bin.id, warehouseId: r.originWarehouseId },
                select: { barcode: true, code: true },
              });
              if (
                !scan ||
                !matchesReturnStockScan(input, {
                  binCode: scan.code,
                  binBarcode: scan.barcode,
                  sku: source.orcaProduct.sku,
                  productBarcode: source.orcaProduct.barcode,
                  lotCode: lot.lotCode,
                })
              )
                throw inventoryError(
                  'SCAN_MISMATCH',
                  'Scan the destination bin; an optional product or lot scan must match the return line.',
                );
              const target = await this.position(
                client,
                command,
                source.productId,
                source.lotId,
                bin.id,
                state,
                source.orcaStock.unitWeightG,
                source.orcaStock.unitVolumeM3,
              );
              const [capacity] = await client.$queryRaw<
                {
                  owner: string | null;
                  weight: string;
                  volume: string;
                  maxWeight: string;
                  maxVolume: string;
                }[]
              >`SELECT o.tenant_id::text AS owner,coalesce((SELECT sum(s.on_hand_qty::numeric*s.unit_weight_g) FROM inventory_stocks s WHERE s.bin_id=b.id),0)::text AS weight,coalesce((SELECT sum(s.on_hand_qty::numeric*s.unit_volume_m3) FROM inventory_stocks s WHERE s.bin_id=b.id),0)::text AS volume,b.max_weight_g::text AS "maxWeight",b.max_volume_m3::text AS "maxVolume" FROM bin_locations b LEFT JOIN bin_occupancies o ON o.bin_id=b.id WHERE b.id=${bin.id}::uuid`;
              if (
                !capacity ||
                (capacity.owner && capacity.owner !== r.tenantId) ||
                source.orcaStock.unitWeightG === null ||
                source.orcaStock.unitVolumeM3 === null ||
                new Prisma.Decimal(capacity.weight)
                  .plus(
                    new Prisma.Decimal(source.orcaStock.unitWeightG).mul(
                      l.receivedQty,
                    ),
                  )
                  .gt(capacity.maxWeight) ||
                new Prisma.Decimal(capacity.volume)
                  .plus(source.orcaStock.unitVolumeM3.mul(l.receivedQty))
                  .gt(capacity.maxVolume)
              )
                throw inventoryError(
                  'BIN_CAPACITY_EXCEEDED',
                  'Choose a compatible same-seller bin with enough physical capacity.',
                );
              const after = await client.inventoryStock.update({
                where: { id: target.id },
                data: {
                  onHandQty: { increment: l.receivedQty },
                  version: { increment: 1 },
                },
              });
              await client.$queryRaw`SELECT id FROM fulfillment_item_lots WHERE id=${source.id}::uuid AND tenant_id=${r.tenantId}::uuid FOR UPDATE`;
              const changed = await client.fulfillmentItemLot.updateMany({
                where: {
                  id: source.id,
                  tenantId: r.tenantId,
                  returnedQty: { lte: source.pickedQty - l.receivedQty },
                },
                data: {
                  returnedQty: { increment: l.receivedQty },
                  version: { increment: 1 },
                },
              });
              if (changed.count !== 1)
                throw inventoryError(
                  'RETURN_QUANTITY_EXCEEDED',
                  'Physical returns exceed original pick provenance.',
                );
              await this.ledger(
                client,
                command,
                context,
                after,
                'RETURN',
                l.receivedQty,
                0,
                'return_line',
                l.id,
                'physical',
              );
              await client.returnLine.update({
                where: { id: l.id },
                data:
                  state === 'SELLABLE'
                    ? { restockedQty: l.receivedQty }
                    : { quarantinedQty: l.receivedQty },
              });
              return [
                {
                  stockId: after.id,
                  onHandQty: after.onHandQty,
                  reservedQty: after.reservedQty,
                },
              ];
            },
          );
          const lines = await tx.returnLine.findMany({
            where: { returnOrderId: id, tenantId: r.tenantId },
          });
          const complete = lines.every(
            (x) =>
              x.receivedQty > 0 &&
              x.restockedQty + x.quarantinedQty + x.disposedQty ===
                x.receivedQty,
          );
          const result = await tx.returnOrder.update({
            where: { id },
            data: {
              version: { increment: 1 },
              ...(complete ? { status: 'COMPLETED' } : {}),
            },
            select: { id: true, version: true, status: true },
          });
          if (complete)
            await tx.$executeRaw`SELECT public.orca_return_handling_intent(${id}::uuid)`;
          return result;
        },
      );
    });
    const meta = stockMeta as { tenantId: string; warehouseId: string } | null;
    if (meta) {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `return-restocked:${id}:${input.lineId}`,
          topic: 'return.restocked',
          tenantId: meta.tenantId,
          warehouseId: meta.warehouseId,
          payload: {
            returnOrderId: id,
            lineId: input.lineId,
            status: result.status,
          },
        })
        .catch(() => undefined);
      void this.realtime
        ?.publishWakeup('outbox_realtime')
        .catch(() => undefined);
    }
    return result;
  }
}
