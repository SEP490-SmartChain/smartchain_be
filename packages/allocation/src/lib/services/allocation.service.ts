import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type OrderStatus } from '@prisma/client';
import { PrismaService, type OrcaSystemRlsContext } from '@orca/db';
import {
  AllocationStockReader,
  InventoryFacade,
  type AllocationCostStock,
} from '@orca/inventory';
import {
  AllocationPolicyPort,
  AllocationCostPort,
  ApplicationError,
} from '@orca/shared';
import {
  allocationError,
  allocationOptions,
  exactVnd,
  planWarehouses,
  splitCod,
  type PlannedParcel,
} from '../domain/allocation-plan';
import { expiryExposure } from '../domain/expiry-loss';

function stockLoss(
  lots: readonly AllocationCostStock[],
  parcels: readonly PlannedParcel[],
): bigint | null {
  let loss = 0n;
  const selected = new Map<string, number>();
  for (const parcel of parcels)
    for (const line of parcel.lines) {
      const key = `${parcel.warehouseId}:${line.productId}`;
      selected.set(key, (selected.get(key) ?? 0) + line.qty);
    }
  const prior = new Map<string, string>();
  for (const lot of lots) {
    const key = `${lot.warehouseId}:${lot.productId}`;
    const allocated = Math.min(lot.qty, selected.get(key) ?? 0);
    selected.set(key, (selected.get(key) ?? 0) - allocated);
    if (lot.remainingDays !== null) {
      if (lot.unitCostVnd === null) return null;
      const exposure = expiryExposure({
        quantity: lot.qty,
        allocated,
        dailyVelocity: lot.dailyVelocity,
        remainingDays: lot.remainingDays,
        unitCostVnd: lot.unitCostVnd,
        priorSalesUnits: prior.get(key) ?? '0',
      });
      loss += BigInt(exposure.lossVnd);
      prior.set(key, exposure.cumulativeSalesUnits);
    }
  }
  return [...selected.values()].some((qty) => qty > 0) ? null : loss;
}

export const ALLOCATION_JOB = 'order_allocation';
@Injectable()
export class AllocationService {
  constructor(
    private readonly db: PrismaService,
    private readonly inventory: InventoryFacade,
    private readonly stock: AllocationStockReader,
    private readonly policy: AllocationPolicyPort,
    private readonly costs: AllocationCostPort,
    private readonly config: ConfigService,
  ) {}
  async fail(tenantId: string, orderId: string): Promise<void> {
    await this.db.withSystemJobContext(
      ALLOCATION_JOB,
      'inventory.update',
      (tx) =>
        tx.$executeRaw`SELECT public.orca_allocation_failure(${orderId}::uuid,${tenantId}::uuid)`,
      { tenantId, jobId: orderId },
    );
  }

  async allocate(tenantId: string, orderId: string): Promise<void> {
    const context: OrcaSystemRlsContext = {
      actorScope: 'SYSTEM',
      systemJob: ALLOCATION_JOB,
      jobId: orderId,
      tenantId,
      action: 'inventory.update',
    };
    await this.db.withOrcaContext(context, async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id=${orderId}::uuid AND tenant_id=${tenantId}::uuid FOR UPDATE`;
      const order = await tx.order.findFirst({
        where: { id: orderId, tenantId },
        include: {
          items: {
            include: {
              product: {
                select: {
                  weightG: true,
                  lengthCm: true,
                  widthCm: true,
                  heightCm: true,
                },
              },
            },
          },
        },
      });
      const renewalRecovery =
        order?.status === 'MANUAL_REVIEW' &&
        order.holdReason === 'RESERVATION_RENEWAL_REQUIRED';
      if (
        !order ||
        (!['VALIDATED', 'BACKORDER', 'ALLOCATED'].includes(order.status) &&
          !renewalRecovery) ||
        (order.holdReason && !renewalRecovery)
      )
        return;
      const [gate] = await tx.$queryRaw<
        { allowed: boolean }[]
      >`SELECT public.orca_allocation_seller_eligible(${tenantId}::uuid) AS allowed`;
      if (!gate?.allowed) return;
      if (order.status === 'ALLOCATED') {
        await this.renewExpired(tx, context, order);
        return;
      }
      if (renewalRecovery) {
        if (await this.renewExpired(tx, context, order)) {
          const now = new Date();
          await this.transition(
            tx,
            order,
            'ALLOCATED',
            'RESERVATION_RENEWED',
            now,
          );
          await tx.operationalException.updateMany({
            where: {
              orderId: order.id,
              tenantId: order.tenantId,
              reasonCode: 'RESERVATION_RENEWAL_REQUIRED',
              status: 'OPEN',
            },
            data: {
              status: 'RESOLVED',
              resolutionRef: `reservation-renewed:${order.id}`,
            },
          });
        }
        return;
      }
      if (
        await tx.fulfillmentOrder.count({
          where: { tenantId, parentOrderId: orderId },
        })
      )
        return;
      const now = new Date();
      // Serialize shared daily capacity across sellers in a stable lock order.
      const warehouses = await tx.warehouse.findMany({
        where: {
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
          deletedAt: null,
        },
        orderBy: { id: 'asc' },
      });
      for (const w of warehouses)
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'allocation-capacity:' + w.id},0))`;
      const quantities = await this.stock.read(
        tx,
        tenantId,
        now,
        order.kind === 'WITHDRAWAL'
          ? (order.requestedLotId ?? undefined)
          : undefined,
      );
      const candidates = [];
      const regions = this.provinceRegions();
      for (const w of warehouses) {
        const [capacity] = await tx.$queryRaw<
          { eligible: boolean }[]
        >`SELECT public.orca_allocation_warehouse_eligible(${w.id}::uuid,${now}::timestamptz) AS eligible`;
        if (
          !capacity?.eligible ||
          (order.kind === 'WITHDRAWAL' && order.requestedWarehouseId !== w.id)
        )
          continue;
        const policy = await this.policy.evaluate(tx, {
          tenantId,
          provinceCode: order.toProvinceCode,
          warehouseId: w.id,
          wardCode: order.toWardCode,
          weightG: order.items.reduce(
            (sum, i) => sum + i.product.weightG * i.qty,
            0,
          ),
          itemCount: order.items.reduce((sum, i) => sum + i.qty, 0),
          codAmountVnd: exactVnd(order.codAmount.toString()).toString(),
          isCod: order.codAmount.gt(0),
        });
        const supply = quantities.filter(
          (q) =>
            q.warehouseId === w.id &&
            order.items.some((i) => i.productId === q.productId),
        );
        const proximity =
          w.provinceCode === order.toProvinceCode
            ? 0
            : regions[order.toProvinceCode] === w.region
              ? 1
              : 2;
        const expiry = supply.flatMap((s) =>
          s.expiresOn ? [Date.parse(s.expiresOn)] : [],
        );
        candidates.push({
          id: w.id,
          rank: proximity,
          stock: Object.fromEntries(supply.map((s) => [s.productId, s.qty])),
          policy,
          expiry: expiry.length ? Math.min(...expiry) : Infinity,
          lane:
            proximity === 0
              ? 'INTRA_PROVINCE'
              : proximity === 1
                ? 'INTRA_REGION'
                : 'INTER_REGION',
        });
      }
      candidates.sort(
        (a, b) =>
          (a.policy.strategy === 'EXPIRY_FIRST' ||
          b.policy.strategy === 'EXPIRY_FIRST'
            ? a.expiry - b.expiry
            : 0) ||
          a.rank - b.rank ||
          a.id.localeCompare(b.id),
      );
      const demand = order.items.map((i) => ({
        id: i.id,
        productId: i.productId,
        qty: i.qty,
        unitValueVnd: i.unitPrice.toString(),
      }));
      let plan = planWarehouses(
        demand,
        candidates.map((c, rank) => ({ ...c, rank })),
      );
      if (plan.status !== 'ALLOCATED') {
        await this.transition(
          tx,
          order,
          plan.status,
          plan.status === 'BACKORDER'
            ? 'INSUFFICIENT_ELIGIBLE_STOCK'
            : 'PARCEL_LIMIT',
          now,
        );
        return;
      }
      const costEvidence: Prisma.InputJsonObject[] = [];
      let costSummary: Prisma.InputJsonObject = {};
      if (
        order.kind === 'SALES' &&
        candidates.some((c) => c.policy.strategy === 'TOTAL_COST')
      ) {
        const costWarehouseIds = new Set(
          candidates.map((candidate) => candidate.id),
        );
        const costStock = (
          await this.stock.readCostInputs(
            tx,
            tenantId,
            now,
            demand.map((line) => line.productId),
          )
        ).filter((lot) => costWarehouseIds.has(lot.warehouseId));
        const splitPenalty = exactVnd(
          this.config.get<string>('ALLOCATION_SPLIT_PENALTY_VND') ?? '0',
        );
        type ScoredPlan = {
          parcels: typeof plan.parcels;
          total: bigint;
          freight: bigint;
          loss: bigint;
        };
        let winner: ScoredPlan | undefined;
        let nearest: ScoredPlan | undefined;
        const nearestPlan = planWarehouses(demand, candidates);
        const rankedOptions = allocationOptions(
          demand,
          candidates.map((c, rank) => ({ ...c, rank })),
        );
        const options =
          nearestPlan.status === 'ALLOCATED'
            ? [
                nearestPlan.parcels,
                ...rankedOptions.filter(
                  (option) =>
                    JSON.stringify(option) !==
                    JSON.stringify(nearestPlan.parcels),
                ),
              ].slice(0, 256)
            : rankedOptions;
        for (const parcels of options) {
          const loss = stockLoss(costStock, parcels);
          let total = splitPenalty * BigInt(parcels.length - 1) + (loss ?? 0n),
            valid = loss !== null,
            sellerFreight = 0n;
          const components: Prisma.InputJsonObject[] = [];
          for (const parcel of parcels) {
            const candidate = candidates.find(
              (c) => c.id === parcel.warehouseId,
            );
            if (!candidate) {
              valid = false;
              break;
            }
            let weightG = 0,
              volume = new Prisma.Decimal(0),
              value = 0n;
            for (const line of parcel.lines) {
              const item = order.items.find((i) => i.id === line.itemId);
              if (!item) {
                valid = false;
                break;
              }
              weightG += item.product.weightG * line.qty;
              volume = volume.plus(
                item.product.lengthCm
                  .mul(item.product.widthCm)
                  .mul(item.product.heightCm)
                  .mul(line.qty),
              );
              value += exactVnd(item.unitPrice.toString()) * BigInt(line.qty);
            }
            const quote = await this.costs.estimate(tx, {
              tenantId,
              warehouseId: parcel.warehouseId,
              lane: candidate.lane,
              weightG,
              volumeCm3: volume.toString(),
              declaredValueVnd: value.toString(),
            });
            if (!quote) {
              valid = false;
              break;
            }
            sellerFreight += exactVnd(quote.sellVnd);
            total += exactVnd(quote.sellVnd);
            components.push({
              ...quote,
              warehouseId: parcel.warehouseId,
              measurementBasis: 'SKU_VOLUME_ESTIMATE',
            });
          }
          costEvidence.push({
            warehouses: parcels.map((p) => p.warehouseId),
            eligible: valid,
            totalVnd: valid ? total.toString() : null,
            sellerFreightVnd: valid ? sellerFreight.toString() : null,
            expectedLossVnd: loss?.toString() ?? null,
            splitPenaltyVnd: (
              splitPenalty * BigInt(parcels.length - 1)
            ).toString(),
            components,
          });
          if (valid && loss !== null) {
            const scored = { parcels, total, freight: sellerFreight, loss };
            if (
              !nearest &&
              nearestPlan.status === 'ALLOCATED' &&
              JSON.stringify(parcels) === JSON.stringify(nearestPlan.parcels)
            )
              nearest = scored;
            if (!winner || total < winner.total) winner = scored;
          }
        }
        if (!winner) {
          await this.transition(
            tx,
            order,
            'MANUAL_REVIEW',
            'ALLOCATION_COST_INPUT_REQUIRED',
            now,
          );
          return;
        }
        plan = { status: 'ALLOCATED', parcels: winner.parcels };
        costSummary = {
          riskModel: 'RESIDUAL_UNSOLD_UNITS_OUTBOUND_CUTOFF_V2',
          selectedTotalVnd: winner.total.toString(),
          selectedFreightVnd: winner.freight.toString(),
          selectedExpectedLossVnd: winner.loss.toString(),
          nearestFreightVnd: nearest?.freight.toString() ?? null,
          extraShippingFeeVnd: nearest
            ? (winner.freight > nearest.freight
                ? winner.freight - nearest.freight
                : 0n
              ).toString()
            : null,
          savedGoodsValueVnd: nearest
            ? (nearest.loss > winner.loss
                ? nearest.loss - winner.loss
                : 0n
              ).toString()
            : null,
          velocityEvidence: costStock.map((lot) => ({
            lotId: lot.lotId,
            warehouseId: lot.warehouseId,
            productId: lot.productId,
            quantity: lot.qty,
            remainingDays: lot.remainingDays,
            dailyVelocity: lot.dailyVelocity,
            hasSufficientHistory: lot.hasSufficientHistory,
            modelVersion: lot.modelVersion,
            unitCostVnd: lot.unitCostVnd,
          })),
        };
      }
      const values = plan.parcels.map((p) =>
        p.lines
          .reduce(
            (sum, line) =>
              sum +
              exactVnd(
                demand.find((d) => d.id === line.itemId)?.unitValueVnd ?? '0',
              ) *
                BigInt(line.qty),
            0n,
          )
          .toString(),
      );
      const freight =
        order.collectionMode === 'DIRECT'
          ? '0'
          : order.shippingFeePayer === 'RECIPIENT'
            ? order.customerShippingFee.toString()
            : '0';
      const totalCollection = (
        exactVnd(order.codAmount.toString()) + exactVnd(freight)
      ).toString();
      const cod = splitCod(totalCollection, freight, values);
      await tx.$executeRawUnsafe('SAVEPOINT allocation_stock');
      try {
        for (const [index, parcel] of plan.parcels.entries()) {
          const id = randomUUID();
          const weight = parcel.lines.reduce(
            (sum, line) =>
              sum +
              (order.items.find((i) => i.id === line.itemId)?.product.weightG ??
                0) *
                line.qty,
            0,
          );
          await tx.fulfillmentOrder.create({
            data: {
              id,
              tenantId,
              parentOrderId: orderId,
              warehouseId: parcel.warehouseId,
              sequenceNo: index + 1,
              codAmount: cod[index] ?? '0',
              chargeableWeightG: weight,
              status: 'CREATED',
            },
          });
          const provenance = [];
          for (const line of [...parcel.lines].sort((a, b) =>
            a.productId.localeCompare(b.productId),
          )) {
            const itemId = randomUUID();
            await tx.fulfillmentOrderItem.create({
              data: {
                id: itemId,
                tenantId,
                fulfillmentOrderId: id,
                warehouseId: parcel.warehouseId,
                parentOrderItemId: line.itemId,
                productId: line.productId,
                qty: line.qty,
              },
            });
            const holds = await this.inventory.reserveFefo(
              {
                tenantId,
                warehouseId: parcel.warehouseId,
                fulfillmentOrderId: id,
                fulfillmentItemId: itemId,
                productId: line.productId,
                qty: line.qty,
                operationKey: `allocate:${orderId}:${index}:${line.itemId}`,
                ...(order.kind === 'WITHDRAWAL' && order.requestedLotId
                  ? { requestedLotId: order.requestedLotId }
                  : {}),
              },
              context,
              tx,
            );
            provenance.push(
              ...holds.map((h) => ({
                lotId: h.lotId,
                binId: h.binId,
                qty: h.qty,
                reason: 'FEFO_FIFO_ELIGIBLE',
              })),
            );
          }
          const selected = candidates.find((c) => c.id === parcel.warehouseId);
          await tx.dispatchDecision.create({
            data: {
              id: randomUUID(),
              tenantId,
              fulfillmentOrderId: id,
              warehouseId: parcel.warehouseId,
              kind: 'ALLOCATION',
              matchedRuleId: selected?.policy.ruleId,
              ruleVersion: selected?.policy.ruleVersion,
              decisionReason:
                order.kind === 'WITHDRAWAL'
                  ? 'SELLER_REQUESTED_WAREHOUSE'
                  : costEvidence.length
                    ? 'TOTAL_COST'
                    : (selected?.policy.strategy ?? 'NEAREST_WAREHOUSE'),
              snapshot: {
                version: costEvidence.length ? 2 : 1,
                provinceCode: order.toProvinceCode,
                rank: selected?.rank ?? 0,
                provenance,
                ...(costEvidence.length
                  ? {
                      costSearch: {
                        method: 'BOUNDED_SUBSETS_RANKED_QUANTITIES',
                        maxPlans: 256,
                        globalOptimum: false,
                        activatingPolicies: candidates
                          .filter(
                            (candidate) =>
                              candidate.policy.strategy === 'TOTAL_COST',
                          )
                          .map((candidate) => ({
                            warehouseId: candidate.id,
                            ruleId: candidate.policy.ruleId,
                            ruleVersion: candidate.policy.ruleVersion,
                          })),
                        ...costSummary,
                        candidates: costEvidence,
                      },
                    }
                  : {}),
              },
            },
          });
          await tx.fulfillmentOrder.update({
            where: { id },
            data: { status: 'STOCK_RESERVED', version: { increment: 1 } },
          });
        }
        await this.transition(
          tx,
          order,
          'ALLOCATED',
          'ELIGIBLE_STOCK_RESERVED',
          now,
        );
        await tx.$executeRawUnsafe('RELEASE SAVEPOINT allocation_stock');
      } catch (error) {
        if (
          error instanceof ApplicationError &&
          error.code === 'INVENTORY.INSUFFICIENT_STOCK'
        ) {
          await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT allocation_stock');
          await this.transition(
            tx,
            order,
            'BACKORDER',
            'INSUFFICIENT_ELIGIBLE_STOCK',
            now,
          );
          return;
        }
        throw error;
      }
    });
  }
  private provinceRegions(): Record<string, string> {
    const raw = this.config.get<string>('REPLENISHMENT_PROVINCE_REGIONS_JSON');
    if (!raw) return { '01': 'NORTH', '48': 'CENTRAL', '79': 'SOUTH' };
    const value: unknown = JSON.parse(raw);
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.values(value).some(
        (v) =>
          typeof v !== 'string' || !['NORTH', 'CENTRAL', 'SOUTH'].includes(v),
      )
    )
      throw allocationError(
        'INVALID_REGION_CONFIG',
        'Province regions must be configured.',
        'VALIDATION',
      );
    return value as Record<string, string>;
  }
  private async renewExpired(
    tx: Prisma.TransactionClient,
    context: OrcaSystemRlsContext,
    order: {
      id: string;
      tenantId: string;
      status: OrderStatus;
      backorderSince: Date | null;
    },
  ): Promise<boolean> {
    const parcels = await tx.fulfillmentOrder.findMany({
      where: {
        tenantId: order.tenantId,
        parentOrderId: order.id,
        status: 'STOCK_RESERVED',
      },
      orderBy: { id: 'asc' },
      select: { id: true, warehouseId: true },
    });
    await tx.$executeRawUnsafe('SAVEPOINT allocation_renewal');
    let renewed = false;
    try {
      for (const parcel of parcels) {
        // Same lock as wave assignment: an assigned parcel is never renewed.
        await tx.$queryRaw`SELECT id FROM fulfillment_orders WHERE id=${parcel.id}::uuid FOR UPDATE`;
        if (
          !(await tx.fulfillmentOrder.findFirst({
            where: { id: parcel.id, status: 'STOCK_RESERVED' },
            select: { id: true },
          }))
        )
          continue;
        const expired = await tx.inventoryReservation.findMany({
          where: {
            tenantId: order.tenantId,
            fulfillmentOrderId: parcel.id,
            status: 'EXPIRED',
            assignedAt: null,
            consumedQty: 0,
          },
          include: {
            orcaFulfillmentItemLot: { select: { fulfillmentItemId: true } },
          },
          orderBy: { id: 'asc' },
        });
        const previous = await tx.inventoryOperationRecord.findMany({
          where: {
            tenantId: order.tenantId,
            operationKey: { in: expired.map((r) => `renew:${r.id}`) },
          },
          select: { operationKey: true },
        });
        const completed = new Set(previous.map((r) => r.operationKey));
        const due = expired.filter((r) => !completed.has(`renew:${r.id}`));
        if (!due.length) continue;
        renewed = true;
        const [warehouse] = await tx.$queryRaw<
          { allowed: boolean }[]
        >`SELECT public.orca_allocation_recovery_warehouse_eligible(${parcel.warehouseId}::uuid) AS allowed`;
        if (!warehouse?.allowed)
          throw allocationError(
            'RENEWAL_UNAVAILABLE',
            'The original warehouse is unavailable for reservation recovery.',
          );
        for (const hold of due) {
          if (!hold.orcaFulfillmentItemLot)
            throw allocationError(
              'RENEWAL_UNAVAILABLE',
              'Expired reservation is missing item provenance.',
            );
          await this.inventory.reserveFefo(
            {
              tenantId: order.tenantId,
              warehouseId: parcel.warehouseId,
              fulfillmentOrderId: parcel.id,
              fulfillmentItemId: hold.orcaFulfillmentItemLot.fulfillmentItemId,
              productId: hold.productId,
              qty: hold.qty,
              expiredReservationId: hold.id,
              operationKey: `renew:${hold.id}`,
            },
            context,
            tx,
          );
        }
      }
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT allocation_renewal');
      return renewed;
    } catch (error) {
      if (
        !(error instanceof ApplicationError) ||
        ![
          'INVENTORY.INSUFFICIENT_STOCK',
          'ALLOCATION.RENEWAL_UNAVAILABLE',
        ].includes(error.code)
      )
        throw error;
      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT allocation_renewal');
      await tx.$executeRaw`SELECT public.orca_allocation_renewal_failure(${order.id}::uuid,${order.tenantId}::uuid)`;
      return false;
    }
  }
  private async transition(
    tx: Prisma.TransactionClient,
    order: {
      id: string;
      tenantId: string;
      status: OrderStatus;
      backorderSince: Date | null;
    },
    status: OrderStatus,
    reason: string,
    now: Date,
  ): Promise<void> {
    if (order.status === status) return;
    await tx.order.update({
      where: { id: order.id },
      data: {
        status,
        holdReason: status === 'MANUAL_REVIEW' ? reason : null,
        backorderSince:
          status === 'BACKORDER' ? (order.backorderSince ?? now) : null,
        version: { increment: 1 },
      },
    });
    await tx.orderStatusHistory.createMany({
      data: [
        {
          id: randomUUID(),
          tenantId: order.tenantId,
          orderId: order.id,
          fromStatus: order.status,
          toStatus: status,
          actorScope: 'SYSTEM',
          systemReference: order.id,
          reason,
        },
      ],
    });
    await tx.outboxEvent.createMany({
      data: [
        {
          id: randomUUID(),
          tenantId: order.tenantId,
          aggregateType: 'order',
          aggregateId: order.id,
          type: `order.${status.toLowerCase()}`,
          payload: {
            version: 1,
            tenantId: order.tenantId,
            orderId: order.id,
            reason,
          },
        },
      ],
    });
  }
}
