import { Injectable } from '@nestjs/common';
import { ApplicationError } from '@orca/shared';

import { AUTO_COD_MAX_QUOTE_CHECKS } from '../../domain/auto-cod-quote';
import { computeParcelCod } from '../../domain/parcel-cod-freeze';
import { packedMoney } from '../../domain/parcel-money';
import {
  isValidEstimateInput,
  isValidParcelDimensions,
} from '../pricing/tier-quote-evaluator';
import type {
  EstimateInput,
  FreightSubtotalGroup,
  OrderFreightRow,
  OrderLookupAssumption,
  OrderLookupItem,
  ParcelDimensions,
  ParcelFreight,
  ParcelInputField,
  ProjectedOrderChild,
  ProjectedSellerOrder,
  QuoteActor,
} from '../shared/entities';
import {
  EstimateLimitPort,
  OrderFreightPort,
  OrderFreightProjectionPort,
  OrderParcelQuotePort,
} from '../shared/ports';

const MAX_ORDER_LOOKUP_CONCURRENCY = 3;
const TERMINAL_ORDER_STATUSES = new Set([
  'CANCELLED',
  'DELIVERED',
  'COMPLETED',
  'RETURNED',
]);

interface PlannedParcelQuote {
  readonly orderId: string;
  readonly fulfillmentOrderId: string | null;
  readonly basis: 'ASSUMED' | 'PACKED';
  readonly input: EstimateInput;
  readonly snapshotKey: string;
}

type ParcelQuoteOutcome =
  | {
      readonly kind: 'ESTIMATED';
      readonly freight: Extract<ParcelFreight, { state: 'ESTIMATED' }>;
    }
  | {
      readonly kind: 'UNAVAILABLE';
      readonly freight: Extract<ParcelFreight, { state: 'UNAVAILABLE' }>;
    };

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      const item = items[current];
      if (item !== undefined) {
        results[current] = await worker(item);
      }
    }
  }

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

function parcelKey(orderId: string, fulfillmentOrderId: string | null): string {
  return `${orderId}::${fulfillmentOrderId ?? '__UNALLOCATED__'}`;
}

function normalizeIsoTimestamp(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value;
}

function orderSnapshotSignature(order: ProjectedSellerOrder): string {
  return JSON.stringify([
    order.orderId,
    order.kind,
    order.status,
    order.version,
    order.deliveryTier,
    order.toProvinceCode,
    order.toWardCode,
    order.collectionMode,
    order.isAutoCod,
    order.codAmountVnd,
    order.customerShippingFeeVnd,
    order.shippingFeePayer,
    order.declaredValueVnd,
    order.totalItemQty,
    order.eligibleWarehouseIds,
    order.children.map((child) => [
      child.fulfillmentOrderId,
      child.warehouseId,
      child.warehouseActive,
      child.status,
      child.version,
      child.codVnd,
      child.itemValueVnd,
      child.packing?.id ?? null,
      child.packing?.version ?? null,
      child.outboundShipment.hasConfirmed,
      child.outboundShipment.hasPending,
      child.recordedFreight?.billableEventId ?? null,
      child.sellerReviewFreight,
    ]),
  ]);
}

function resolveUnallocatedOrderCodVnd(order: ProjectedSellerOrder): string {
  const baseCod = BigInt(order.codAmountVnd);
  const recipientShippingFee =
    order.collectionMode !== 'DIRECT' && order.shippingFeePayer === 'RECIPIENT'
      ? BigInt(order.customerShippingFeeVnd)
      : 0n;
  return (baseCod + recipientShippingFee).toString();
}

function roundPositiveCm(value: string | number): number | null {
  const parsed = typeof value === 'number' ? value : Number(value.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  const ceiled = Math.ceil(parsed);
  return ceiled >= 1 && ceiled <= 1_000 ? ceiled : null;
}

function buildPackedParcel(
  child: ProjectedOrderChild,
): ParcelDimensions | null {
  if (!child.packing) {
    return null;
  }
  const weightG = Math.ceil(child.packing.actualWeightG);
  const lengthCm = roundPositiveCm(child.packing.actualLengthCm);
  const widthCm = roundPositiveCm(child.packing.actualWidthCm);
  const heightCm = roundPositiveCm(child.packing.actualHeightCm);
  const itemCount = Math.max(1, Math.trunc(child.itemQty));
  if (
    !Number.isSafeInteger(weightG) ||
    weightG < 1 ||
    lengthCm === null ||
    widthCm === null ||
    heightCm === null
  ) {
    return null;
  }
  const parcel: ParcelDimensions = {
    weightG,
    lengthCm,
    widthCm,
    heightCm,
    itemCount,
  };
  return isValidParcelDimensions(parcel) ? parcel : null;
}

function computeSubtotalGroup(
  parcels: readonly { freight: ParcelFreight }[],
  targetState: 'RECORDED' | 'ESTIMATED',
): FreightSubtotalGroup {
  let count = 0;
  let total = 0n;
  for (const parcel of parcels) {
    if (parcel.freight.state === targetState) {
      count += 1;
      total += BigInt(parcel.freight.amountVnd);
    }
  }
  return {
    count,
    subtotalVnd: count > 0 ? total.toString() : null,
  };
}

export function resolveChildMoney(
  order: ProjectedSellerOrder,
  child: ProjectedOrderChild,
): { codVnd: string; declaredValueVnd: string } | null {
  if (order.children.length === 1) {
    return {
      codVnd: child.codVnd,
      declaredValueVnd: order.declaredValueVnd,
    };
  }
  const totalChildrenCod = order.children.reduce(
    (sum, item) => sum + BigInt(item.codVnd),
    0n,
  );
  const buyerFreight =
    order.collectionMode === 'DIRECT' ? '0' : order.customerShippingFeeVnd;
  const firstChild = [...order.children].sort(
    (a, b) => a.sequenceNo - b.sequenceNo,
  )[0];
  const effectiveFreight =
    firstChild && BigInt(firstChild.codVnd) >= BigInt(buyerFreight)
      ? buyerFreight
      : '0';
  const merchandiseCod =
    totalChildrenCod >= BigInt(effectiveFreight)
      ? (totalChildrenCod - BigInt(effectiveFreight)).toString()
      : '0';

  try {
    return packedMoney(
      order.children.map((item) => ({
        id: item.fulfillmentOrderId,
        sequence_no: item.sequenceNo,
        cod_vnd: item.codVnd,
        item_value_vnd: item.itemValueVnd,
      })),
      child.fulfillmentOrderId,
      merchandiseCod,
      effectiveFreight,
      order.declaredValueVnd,
    );
  } catch {
    return null;
  }
}

@Injectable()
export class OrderFreightService implements OrderFreightPort {
  constructor(
    private readonly projection: OrderFreightProjectionPort,
    private readonly parcelQuote: OrderParcelQuotePort,
    private readonly limiter: EstimateLimitPort,
  ) {}

  private async quoteParcel(
    actor: QuoteActor,
    task: PlannedParcelQuote,
    order: ProjectedSellerOrder,
  ) {
    const { input } = task;
    let quote = await this.parcelQuote.quoteTier(
      actor,
      input,
      order.deliveryTier,
    );
    if (!order.isAutoCod) return quote;

    // Existing intents and confirmed bookings are excluded by the caller. For a read-only
    // estimate of another AUTO parcel, recheck the displayed fee with its implied buyer COD.
    let quotedCodVnd = input.codVnd;
    const seen = new Set<string>();
    for (let check = 1; check <= AUTO_COD_MAX_QUOTE_CHECKS; check++) {
      if (quote.result.status !== 'QUOTED') return quote;
      const nextCodVnd = computeParcelCod(input.codVnd, quote.result.amountVnd);
      if (check > 1 && quotedCodVnd === nextCodVnd) return quote;
      if (check === AUTO_COD_MAX_QUOTE_CHECKS || seen.has(nextCodVnd)) break;
      seen.add(nextCodVnd);
      await this.limiter.consume(actor, 1);
      quotedCodVnd = nextCodVnd;
      quote = await this.parcelQuote.quoteTier(
        actor,
        { ...input, codVnd: quotedCodVnd },
        order.deliveryTier,
      );
    }
    return {
      ...quote,
      result: {
        tier: order.deliveryTier,
        status: 'UNAVAILABLE',
        reason: 'NO_QUOTE',
      } as const,
    };
  }

  async status(
    actor: QuoteActor,
    orderIds: readonly string[],
    includeDispatchReview = false,
  ): Promise<readonly OrderFreightRow[]> {
    const projected = await this.projection.project(
      actor,
      orderIds,
      includeDispatchReview,
    );
    const byId = new Map(projected.map((order) => [order.orderId, order]));
    const asOf = new Date().toISOString();

    return orderIds.map((orderId) => {
      const order = byId.get(orderId);
      if (!order) {
        return { orderId, state: 'NOT_FOUND' } satisfies OrderFreightRow;
      }
      return this.buildRow(
        order,
        asOf,
        undefined,
        new Map(),
        includeDispatchReview,
      );
    });
  }

  async lookup(
    actor: QuoteActor,
    items: readonly OrderLookupItem[],
    includeDispatchReview = false,
  ): Promise<readonly OrderFreightRow[]> {
    const orderIds = items.map((item) => item.orderId);
    const initialProjected = await this.projection.project(
      actor,
      orderIds,
      includeDispatchReview,
    );
    const initialById = new Map(
      initialProjected.map((order) => [order.orderId, order]),
    );
    const assumptionsByOrderId = new Map<
      string,
      ReadonlyMap<string | null, OrderLookupAssumption>
    >();
    for (const item of items) {
      const assumptionMap = new Map<string | null, OrderLookupAssumption>();
      for (const assumption of item.assumptions ?? []) {
        assumptionMap.set(assumption.fulfillmentOrderId, assumption);
      }
      assumptionsByOrderId.set(item.orderId, assumptionMap);
    }

    const canQuoteSeller =
      actor.sellerStatus !== 'SUSPENDED' && actor.sellerStatus !== 'CLOSED';
    const quoteTasks: PlannedParcelQuote[] = [];
    const preEvaluatedUnquoted = new Map<string, ParcelFreight>();

    for (const item of items) {
      const order = initialById.get(item.orderId);
      if (!order) continue;
      const assumptionMap = assumptionsByOrderId.get(item.orderId) ?? new Map();

      if (order.kind === 'WITHDRAWAL') {
        continue;
      }

      if (order.children.length === 0) {
        if (TERMINAL_ORDER_STATUSES.has(order.status)) {
          continue;
        }
        const key = parcelKey(order.orderId, null);
        if (!canQuoteSeller) {
          preEvaluatedUnquoted.set(key, {
            state: 'UNAVAILABLE',
            reason: 'ORIGIN_UNAVAILABLE',
          });
          continue;
        }
        if (!order.toProvinceCode.trim() || !order.toWardCode.trim()) {
          preEvaluatedUnquoted.set(key, {
            state: 'UNAVAILABLE',
            reason: 'ORDER_DATA_INCOMPLETE',
          });
          continue;
        }
        const assumption = assumptionMap.get(null);
        const missingFields: ParcelInputField[] = [];
        if (!assumption) {
          missingFields.push('origin', 'parcel', 'oneParcelConfirmation');
        } else {
          if (!assumption.originWarehouseId) missingFields.push('origin');
          if (
            !assumption.parcel ||
            !isValidParcelDimensions(assumption.parcel)
          ) {
            missingFields.push('parcel');
          }
        }
        if (missingFields.length > 0) {
          preEvaluatedUnquoted.set(key, {
            state: 'NEEDS_INPUT',
            fields: missingFields,
          });
          continue;
        }
        if (
          !assumption?.originWarehouseId ||
          !order.eligibleWarehouseIds.includes(assumption.originWarehouseId)
        ) {
          preEvaluatedUnquoted.set(key, {
            state: 'UNAVAILABLE',
            reason: 'ORIGIN_UNAVAILABLE',
          });
          continue;
        }
        if (!assumption.parcel) continue;
        const resolvedParcel: ParcelDimensions = {
          ...assumption.parcel,
          itemCount:
            Number.isSafeInteger(order.totalItemQty) && order.totalItemQty >= 1
              ? order.totalItemQty
              : assumption.parcel.itemCount,
        };
        const estimateInput: EstimateInput = {
          originWarehouseId: assumption.originWarehouseId,
          toProvinceCode: order.toProvinceCode,
          toWardCode: order.toWardCode,
          parcel: resolvedParcel,
          declaredValueVnd: order.declaredValueVnd,
          codVnd: resolveUnallocatedOrderCodVnd(order),
        };
        if (!isValidEstimateInput(estimateInput)) {
          preEvaluatedUnquoted.set(key, {
            state: 'UNAVAILABLE',
            reason: 'ORDER_DATA_INCOMPLETE',
          });
          continue;
        }
        quoteTasks.push({
          orderId: order.orderId,
          fulfillmentOrderId: null,
          basis: 'ASSUMED',
          input: estimateInput,
          snapshotKey: orderSnapshotSignature(order),
        });
        continue;
      }

      for (const child of order.children) {
        const key = parcelKey(order.orderId, child.fulfillmentOrderId);
        if (
          child.recordedFreight ||
          child.sellerReviewFreight ||
          child.outboundShipment.hasConfirmed ||
          child.outboundShipment.hasPending ||
          TERMINAL_ORDER_STATUSES.has(order.status) ||
          TERMINAL_ORDER_STATUSES.has(child.status)
        ) {
          continue;
        }
        if (!canQuoteSeller) {
          preEvaluatedUnquoted.set(key, {
            state: 'UNAVAILABLE',
            reason: 'ORIGIN_UNAVAILABLE',
          });
          continue;
        }
        if (!order.toProvinceCode.trim() || !order.toWardCode.trim()) {
          preEvaluatedUnquoted.set(key, {
            state: 'UNAVAILABLE',
            reason: 'ORDER_DATA_INCOMPLETE',
          });
          continue;
        }
        if (
          !child.warehouseActive ||
          !order.eligibleWarehouseIds.includes(child.warehouseId)
        ) {
          preEvaluatedUnquoted.set(key, {
            state: 'UNAVAILABLE',
            reason: 'ORIGIN_UNAVAILABLE',
          });
          continue;
        }
        const packedParcel = buildPackedParcel(child);
        const assumption = assumptionMap.get(child.fulfillmentOrderId);
        let resolvedParcel: ParcelDimensions | null = packedParcel;
        let basis: 'ASSUMED' | 'PACKED' = 'PACKED';

        if (!resolvedParcel) {
          if (child.packing) {
            preEvaluatedUnquoted.set(key, {
              state: 'UNAVAILABLE',
              reason: 'ORDER_DATA_INCOMPLETE',
            });
            continue;
          }
          if (
            !assumption?.parcel ||
            !isValidParcelDimensions(assumption.parcel)
          ) {
            preEvaluatedUnquoted.set(key, {
              state: 'NEEDS_INPUT',
              fields: ['parcel'],
            });
            continue;
          }
          resolvedParcel = assumption.parcel;
          basis = 'ASSUMED';
        }

        const money = resolveChildMoney(order, child);
        if (!money || !resolvedParcel) {
          preEvaluatedUnquoted.set(key, {
            state: 'UNAVAILABLE',
            reason: 'ORDER_DATA_INCOMPLETE',
          });
          continue;
        }

        const estimateInput: EstimateInput = {
          originWarehouseId: child.warehouseId,
          toProvinceCode: order.toProvinceCode,
          toWardCode: order.toWardCode,
          parcel: resolvedParcel,
          declaredValueVnd: money.declaredValueVnd,
          codVnd: money.codVnd,
        };
        if (!isValidEstimateInput(estimateInput)) {
          preEvaluatedUnquoted.set(key, {
            state: 'UNAVAILABLE',
            reason: 'ORDER_DATA_INCOMPLETE',
          });
          continue;
        }
        quoteTasks.push({
          orderId: order.orderId,
          fulfillmentOrderId: child.fulfillmentOrderId,
          basis,
          input: estimateInput,
          snapshotKey: orderSnapshotSignature(order),
        });
      }
    }

    const quoteOutcomes = new Map<string, ParcelQuoteOutcome>();
    let finalById = initialById;

    if (quoteTasks.length > 0) {
      const tasksByOrderId = new Map<string, PlannedParcelQuote[]>();
      for (const task of quoteTasks) {
        const group = tasksByOrderId.get(task.orderId);
        if (group) {
          group.push(task);
        } else {
          tasksByOrderId.set(task.orderId, [task]);
        }
      }

      const admittedTasks: PlannedParcelQuote[] = [];
      const deferredTasks: PlannedParcelQuote[] = [];
      let rateLimitReached = false;

      for (const groupTasks of tasksByOrderId.values()) {
        if (rateLimitReached) {
          deferredTasks.push(...groupTasks);
          continue;
        }
        try {
          await this.limiter.consume(actor, groupTasks.length);
          admittedTasks.push(...groupTasks);
        } catch (error) {
          if (
            error instanceof ApplicationError &&
            error.category === 'RATE_LIMIT' &&
            admittedTasks.length > 0
          ) {
            rateLimitReached = true;
            deferredTasks.push(...groupTasks);
            continue;
          }
          throw error;
        }
      }

      for (const task of deferredTasks) {
        preEvaluatedUnquoted.set(
          parcelKey(task.orderId, task.fulfillmentOrderId),
          { state: 'NOT_QUOTED' },
        );
      }

      if (admittedTasks.length > 0) {
        const completed = await mapWithConcurrency(
          admittedTasks,
          MAX_ORDER_LOOKUP_CONCURRENCY,
          async (task) => {
            const order = initialById.get(task.orderId);
            if (!order) {
              return null;
            }
            try {
              const tierQuoted = await this.quoteParcel(actor, task, order);
              const outcome: ParcelQuoteOutcome =
                tierQuoted.result.status === 'QUOTED'
                  ? {
                      kind: 'ESTIMATED',
                      freight: {
                        state: 'ESTIMATED',
                        amountVnd: tierQuoted.result.amountVnd,
                        quotedAt: tierQuoted.quotedAt,
                        refreshAfter: tierQuoted.refreshAfter,
                        tier: tierQuoted.result.tier,
                        basis: task.basis,
                        origin: tierQuoted.origin,
                      },
                    }
                  : {
                      kind: 'UNAVAILABLE',
                      freight: {
                        state: 'UNAVAILABLE',
                        reason: tierQuoted.result.reason,
                      },
                    };
              return {
                key: parcelKey(task.orderId, task.fulfillmentOrderId),
                snapshotKey: task.snapshotKey,
                outcome,
              };
            } catch (error) {
              const reason =
                error instanceof ApplicationError &&
                error.category === 'NOT_FOUND'
                  ? ('ORIGIN_UNAVAILABLE' as const)
                  : error instanceof ApplicationError &&
                      error.category === 'VALIDATION'
                    ? ('ORDER_DATA_INCOMPLETE' as const)
                    : ('TEMPORARY' as const);
              return {
                key: parcelKey(task.orderId, task.fulfillmentOrderId),
                snapshotKey: task.snapshotKey,
                outcome: {
                  kind: 'UNAVAILABLE',
                  freight: {
                    state: 'UNAVAILABLE',
                    reason,
                  },
                } satisfies ParcelQuoteOutcome,
              };
            }
          },
        );

        const quotedOrderIds = [
          ...new Set(admittedTasks.map((task) => task.orderId)),
        ];
        const refreshed = await this.projection.project(
          actor,
          quotedOrderIds,
          includeDispatchReview,
        );
        finalById = new Map(initialById);
        for (const id of quotedOrderIds) {
          finalById.delete(id);
        }
        for (const freshOrder of refreshed) {
          finalById.set(freshOrder.orderId, freshOrder);
        }

        for (const entry of completed) {
          if (!entry) continue;
          const [orderId] = entry.key.split('::');
          const freshOrder = orderId ? finalById.get(orderId) : undefined;
          if (!freshOrder) continue;
          if (orderSnapshotSignature(freshOrder) !== entry.snapshotKey) {
            quoteOutcomes.set(entry.key, {
              kind: 'UNAVAILABLE',
              freight: { state: 'UNAVAILABLE', reason: 'ORDER_DATA_CHANGED' },
            });
          } else {
            quoteOutcomes.set(entry.key, entry.outcome);
          }
        }
      }
    }

    const asOf = new Date().toISOString();
    return orderIds.map((orderId) => {
      const order = finalById.get(orderId);
      if (!order) {
        return { orderId, state: 'NOT_FOUND' } satisfies OrderFreightRow;
      }
      return this.buildRow(
        order,
        asOf,
        quoteOutcomes,
        preEvaluatedUnquoted,
        includeDispatchReview,
      );
    });
  }

  private buildRow(
    order: ProjectedSellerOrder,
    asOf: string,
    quoteOutcomes: ReadonlyMap<string, ParcelQuoteOutcome> | undefined,
    preEvaluated: ReadonlyMap<string, ParcelFreight>,
    includeDispatchReview: boolean,
  ): OrderFreightRow {
    const isStatusOnly = quoteOutcomes === undefined;

    if (order.kind === 'WITHDRAWAL') {
      const parcels =
        order.children.length > 0
          ? order.children.map((child) => ({
              fulfillmentOrderId: child.fulfillmentOrderId,
              freight: { state: 'NOT_APPLICABLE' } satisfies ParcelFreight,
            }))
          : [
              {
                fulfillmentOrderId: null,
                freight: { state: 'NOT_APPLICABLE' } satisfies ParcelFreight,
              },
            ];
      return {
        orderId: order.orderId,
        state: 'VISIBLE',
        orderVersion: order.version,
        sourceRevision: order.sourceRevision,
        asOf,
        parcelCount: order.children.length > 0 ? order.children.length : null,
        recorded: { count: 0, subtotalVnd: null },
        estimated: { count: 0, subtotalVnd: null },
        parcels,
      };
    }

    if (order.children.length === 0) {
      const key = parcelKey(order.orderId, null);
      let freight: ParcelFreight;
      if (TERMINAL_ORDER_STATUSES.has(order.status)) {
        freight = { state: 'NOT_APPLICABLE' };
      } else {
        const quoted = quoteOutcomes?.get(key);
        const pre = preEvaluated.get(key);
        freight = quoted
          ? quoted.freight
          : (pre ?? {
              state: 'NEEDS_INPUT',
              fields: ['origin', 'parcel', 'oneParcelConfirmation'],
            });
      }
      const parcels = [{ fulfillmentOrderId: null, freight }];
      return {
        orderId: order.orderId,
        state: 'VISIBLE',
        orderVersion: order.version,
        sourceRevision: order.sourceRevision,
        asOf,
        parcelCount: null,
        recorded: computeSubtotalGroup(parcels, 'RECORDED'),
        estimated: computeSubtotalGroup(parcels, 'ESTIMATED'),
        parcels,
      };
    }

    const parcels = order.children.map((child) => {
      const key = parcelKey(order.orderId, child.fulfillmentOrderId);
      let freight: ParcelFreight;
      if (child.recordedFreight) {
        freight = {
          state: 'RECORDED',
          amountVnd: child.recordedFreight.amountVnd,
          recordedAt: normalizeIsoTimestamp(child.recordedFreight.recordedAt),
        };
      } else if (child.sellerReviewFreight?.state === 'APPROVED') {
        const bookingState = child.outboundShipment.hasConfirmed
          ? 'RECORDED_FEE_MISSING'
          : child.outboundShipment.hasPending
            ? 'BOOKING_PENDING'
            : undefined;
        freight = {
          ...child.sellerReviewFreight,
          ...(bookingState ? { bookingState } : {}),
        };
      } else if (child.outboundShipment.hasConfirmed) {
        freight = { state: 'RECORDED_FEE_MISSING' };
      } else if (child.outboundShipment.hasPending) {
        freight = { state: 'BOOKING_PENDING' };
      } else if (
        TERMINAL_ORDER_STATUSES.has(order.status) ||
        TERMINAL_ORDER_STATUSES.has(child.status)
      ) {
        freight = { state: 'NOT_APPLICABLE' };
      } else if (child.sellerReviewFreight) {
        freight = child.sellerReviewFreight;
      } else if (!isStatusOnly) {
        const quoted = quoteOutcomes.get(key);
        const pre = preEvaluated.get(key);
        freight = quoted ? quoted.freight : (pre ?? { state: 'NOT_QUOTED' });
      } else if (
        !child.warehouseActive ||
        !order.eligibleWarehouseIds.includes(child.warehouseId)
      ) {
        freight = { state: 'UNAVAILABLE', reason: 'ORIGIN_UNAVAILABLE' };
      } else if (!child.packing) {
        freight = { state: 'NEEDS_INPUT', fields: ['parcel'] };
      } else {
        freight = { state: 'NOT_QUOTED' };
      }

      const trackingNumber =
        child.outboundShipment.trackingNumber?.trim() || null;
      const carrierCode = trackingNumber
        ? child.outboundShipment.carrierCode?.trim() || null
        : null;

      return {
        fulfillmentOrderId: child.fulfillmentOrderId,
        ...(includeDispatchReview ? { parcelNumber: child.sequenceNo } : {}),
        ...(trackingNumber
          ? { trackingNumber, ...(carrierCode ? { carrierCode } : {}) }
          : {}),
        freight,
      };
    });

    return {
      orderId: order.orderId,
      state: 'VISIBLE',
      orderVersion: order.version,
      sourceRevision: order.sourceRevision,
      asOf,
      parcelCount: order.children.length,
      recorded: computeSubtotalGroup(parcels, 'RECORDED'),
      estimated: computeSubtotalGroup(parcels, 'ESTIMATED'),
      parcels,
    };
  }
}
