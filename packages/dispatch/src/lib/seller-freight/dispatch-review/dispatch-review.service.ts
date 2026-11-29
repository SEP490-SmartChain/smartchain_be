import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '@orca/db';
import { ApplicationError } from '@orca/shared';

import { AUTO_COD_MAX_QUOTE_CHECKS } from '../../domain/auto-cod-quote';
import { computeParcelCod } from '../../domain/parcel-cod-freeze';
import { resolveChildMoney } from '../order-lookup/order-freight.service';
import { SellerQuoteService } from '../pricing/seller-quote.service';
import {
  isValidEstimateInput,
  isValidParcelDimensions,
} from '../pricing/tier-quote-evaluator';
import {
  FreightMarkupReader,
  freightSaleVnd,
  type FreightMarkup,
} from '../runtime/freight-markup.reader';
import {
  DispatchReviewPort,
  type DispatchConfirmRow,
  type DispatchReviewInput,
  type DispatchReviewRow,
  type OrderOption,
  type ParcelOffer,
  type SelectedOrderOption,
} from '../shared/dispatch-review';
import {
  SELLER_QUOTE_REFRESH_WINDOW_MS,
  type EstimateInput,
  type OrderLookupItem,
  type ProjectedOrderChild,
  type ProjectedSellerOrder,
  type QuoteActor,
  type Tier,
} from '../shared/entities';
import { EstimateLimitPort, OrderFreightProjectionPort } from '../shared/ports';

interface ParcelInput {
  readonly child: ProjectedOrderChild;
  readonly input: EstimateInput;
}

interface StoredParcelOffer extends ParcelOffer {
  readonly carrierId: string;
  readonly serviceId: string;
  readonly parcelVersion: number;
  readonly warehouseId: string;
}

interface StoredOrderOption extends OrderOption {
  readonly parcels: readonly StoredParcelOffer[];
}

function unavailable(orderId: string, reason: string): DispatchReviewRow {
  return { orderId, state: 'UNAVAILABLE', reason };
}

function parcelInputs(
  order: ProjectedSellerOrder,
  item: OrderLookupItem,
): readonly ParcelInput[] | string {
  if (order.kind !== 'SALES' || order.dispatchMode !== 'SELLER_REVIEW') {
    return 'INVALID_STATE';
  }
  if (order.status !== 'ALLOCATED') return 'ORDER_NOT_ALLOCATED';

  const children = order.children.filter(
    (child) => child.status !== 'CANCELLED',
  );
  if (children.length === 0) return 'ORDER_NOT_ALLOCATED';

  const assumptions = new Map(
    item.assumptions?.map((assumption) => [
      assumption.fulfillmentOrderId?.toLowerCase(),
      assumption,
    ]),
  );
  const planned: ParcelInput[] = [];
  for (const child of children) {
    if (
      child.packing ||
      child.outboundShipment.hasPending ||
      child.outboundShipment.hasConfirmed
    ) {
      return 'INVALID_STATE';
    }
    if (
      !child.warehouseActive ||
      !order.eligibleWarehouseIds.includes(child.warehouseId)
    ) {
      return 'ORIGIN_UNAVAILABLE';
    }
    const assumption = assumptions.get(child.fulfillmentOrderId);
    if (
      assumption?.originWarehouseId &&
      assumption.originWarehouseId.toLowerCase() !== child.warehouseId
    ) {
      return 'ORIGIN_UNAVAILABLE';
    }
    const parcel = assumption?.parcel ?? child.estimatedParcel;
    if (!parcel || !isValidParcelDimensions(parcel)) {
      return 'NEEDS_PARCEL_INPUT';
    }
    const money = resolveChildMoney(order, child);
    if (!money) return 'ORDER_DATA_INCOMPLETE';
    const input: EstimateInput = {
      originWarehouseId: child.warehouseId,
      toProvinceCode: order.toProvinceCode,
      toWardCode: order.toWardCode,
      parcel: { ...parcel, itemCount: child.itemQty },
      ...money,
    };
    if (!isValidEstimateInput(input)) return 'ORDER_DATA_INCOMPLETE';
    planned.push({ child, input });
  }
  return planned;
}

function publicOption(option: StoredOrderOption): OrderOption {
  return {
    optionRef: option.optionRef,
    totalVnd: option.totalVnd,
    parcels: option.parcels.map(
      ({ parcelRef, carrierName, serviceName, amountVnd }) => ({
        parcelRef,
        carrierName,
        serviceName,
        amountVnd,
      }),
    ),
  };
}

@Injectable()
export class DispatchReviewService implements DispatchReviewPort {
  constructor(
    private readonly db: PrismaService,
    private readonly projection: OrderFreightProjectionPort,
    private readonly quotes: SellerQuoteService,
    private readonly limiter: EstimateLimitPort,
    private readonly markup: FreightMarkupReader,
  ) {}

  async suggest(
    actor: QuoteActor,
    input: DispatchReviewInput,
  ): Promise<readonly DispatchReviewRow[]> {
    const orderIds = input.items.map((item) => item.orderId.toLowerCase());
    const projected = await this.projection.project(actor, orderIds);
    const orders = new Map(projected.map((order) => [order.orderId, order]));
    const markup = await this.markup.forSeller(actor);
    const results: DispatchReviewRow[] = [];
    for (const item of input.items) {
      const orderId = item.orderId.toLowerCase();
      const order = orders.get(orderId);
      results.push(
        order
          ? await this.quoteOrder(
              actor,
              order,
              item,
              input.deliveryTier,
              markup,
              input.includeQuoteValidity,
            )
          : unavailable(orderId, 'NOT_FOUND'),
      );
    }
    return results;
  }

  private async quoteOrder(
    actor: QuoteActor,
    order: ProjectedSellerOrder,
    item: OrderLookupItem,
    tier: Tier,
    markup: FreightMarkup,
    includeQuoteValidity = false,
  ): Promise<DispatchReviewRow> {
    const inputs = parcelInputs(order, item);
    if (typeof inputs === 'string') return unavailable(order.orderId, inputs);
    const expiry = new Date(Date.now() + SELLER_QUOTE_REFRESH_WINDOW_MS);
    let options: StoredParcelOffer[][] = [[]];
    try {
      await this.limiter.consume(actor, inputs.length);
      for (const { child, input } of inputs) {
        const result = await this.quotes.dispatchOptions(actor, input, tier);
        if ('reason' in result)
          return unavailable(order.orderId, result.reason);
        const parcelOffers: StoredParcelOffer[] = [];
        for (const option of result.options) {
          let currentPurchaseVnd = option.purchaseVnd;
          let converged = true;
          if (
            order.isAutoCod &&
            typeof this.quotes.recheckDispatchOption === 'function'
          ) {
            converged = false;
            const seenCod = new Set<string>();
            let quotedCod = input.codVnd;
            for (let check = 1; check <= AUTO_COD_MAX_QUOTE_CHECKS; check++) {
              let nextCod: string;
              try {
                nextCod = computeParcelCod(
                  input.codVnd,
                  freightSaleVnd(currentPurchaseVnd, markup.markupVnd),
                );
              } catch {
                break;
              }
              if (check > 1 && nextCod === quotedCod) {
                converged = true;
                break;
              }
              if (check === AUTO_COD_MAX_QUOTE_CHECKS || seenCod.has(nextCod)) {
                break;
              }
              seenCod.add(nextCod);
              quotedCod = nextCod;
              const rechecked = await this.quotes.recheckDispatchOption(
                actor,
                { ...input, codVnd: quotedCod },
                tier,
                option.serviceId,
              );
              if (!rechecked) break;
              currentPurchaseVnd = rechecked.purchaseVnd;
            }
          }
          if (!converged) continue;
          parcelOffers.push({
            parcelRef: child.fulfillmentOrderId,
            parcelVersion: child.version,
            warehouseId: child.warehouseId,
            carrierId: option.carrierId,
            carrierName: option.carrierName,
            serviceId: option.serviceId,
            serviceName: option.serviceName,
            amountVnd: freightSaleVnd(currentPurchaseVnd, markup.markupVnd),
          });
        }
        if (parcelOffers.length === 0) {
          return unavailable(order.orderId, 'NO_QUOTE');
        }
        // ORCA allocation produces at most three parcels and ranking retains active eligible offers.
        options = options.flatMap((existing) =>
          parcelOffers.map((offer) => [...existing, offer]),
        );
      }
    } catch (error) {
      if (!(error instanceof ApplicationError)) throw error;
      if (error.category === 'NOT_FOUND')
        return unavailable(order.orderId, 'ORIGIN_UNAVAILABLE');
      if (error.category === 'VALIDATION')
        return unavailable(order.orderId, 'ORDER_DATA_INCOMPLETE');
      if (error.category === 'RATE_LIMIT')
        return unavailable(order.orderId, 'RATE_LIMIT');
      throw error;
    }
    const [fresh] = await this.projection.project(actor, [order.orderId]);
    if (fresh?.sourceRevision !== order.sourceRevision)
      return unavailable(order.orderId, 'ORDER_DATA_CHANGED');

    const offers = options.map(
      (parcels): StoredOrderOption => ({
        optionRef: randomUUID(),
        parcels,
        totalVnd: parcels
          .reduce((total, parcel) => total + BigInt(parcel.amountVnd), 0n)
          .toString(),
      }),
    );
    const [recommended] = offers;
    if (!recommended) return unavailable(order.orderId, 'NO_QUOTE');
    const saved = await this.db.withOrcaActor(
      {
        actorScope: 'TENANT',
        action: 'freight_quote.read',
        tenantId: actor.tenantId,
        sellerUserId: actor.sellerUserId,
      },
      async (tx) => {
        for (const offer of offers) {
          const [row] = await tx.$queryRaw<{ stored: boolean }[]>`
            SELECT public.orca_store_dispatch_offer(
              ${offer.optionRef}::uuid, ${order.orderId}::uuid, ${order.version}::integer,
              ${order.sourceRevision}, ${tier}, ${markup.version}::integer,
              ${JSON.stringify(offer.parcels)}::jsonb, ${expiry}::timestamptz
            ) AS stored
          `;
          if (!row?.stored) return false;
        }
        return true;
      },
    );
    if (!saved) return unavailable(order.orderId, 'ORDER_DATA_CHANGED');
    return {
      orderId: order.orderId,
      state: 'QUOTED',
      recommendedRef: recommended.optionRef,
      ...(includeQuoteValidity
        ? {
            expiresAt: expiry.toISOString(),
            sourceRevision: order.sourceRevision,
          }
        : {}),
      options: offers.map(publicOption),
    };
  }

  async confirm(
    actor: QuoteActor,
    items: readonly SelectedOrderOption[],
    idempotencyKey: string,
  ): Promise<readonly DispatchConfirmRow[]> {
    const selections = items.map(({ orderId, optionRef }) => ({
      orderId: orderId.toLowerCase(),
      optionRef: optionRef.toLowerCase(),
    }));
    return this.db.withOrcaActor(
      {
        actorScope: 'TENANT',
        action: 'orders.update',
        tenantId: actor.tenantId,
        sellerUserId: actor.sellerUserId,
      },
      async (tx) => {
        const [row] = await tx.$queryRaw<
          { items: DispatchConfirmRow[] | null }[]
        >`
          SELECT public.orca_confirm_dispatch_offers(
            ${idempotencyKey}, ${JSON.stringify(selections)}::jsonb
          ) AS items
        `;
        if (!row)
          throw new Error('Dispatch confirmation database result missing');
        if (row.items === null) {
          throw new ApplicationError({
            category: 'CONFLICT',
            code: 'ORDERS.IDEMPOTENCY_CONFLICT',
            message:
              'Dispatch confirmation key was used with different selections.',
          });
        }
        return row.items;
      },
    );
  }
}
