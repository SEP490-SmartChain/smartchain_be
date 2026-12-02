import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';

import { orderIntakeError } from '../domain/order-intake.errors';
import { hashOrderPayload } from '../domain/order-payload-hash';
import { BillingFacade } from '../ports/billing-facade';
import {
  ORDER_INGEST_SCOPE,
  ORDER_RECEIVED_EVENT,
  type OrderAccepted,
  type OrderIntakePrincipal,
  type OrderIntakeInput,
  type OrderSellerPrincipal,
} from '../domain/order-intake.types';
import { OrderIntakeRepository } from './order-intake.repository';

@Injectable()
export class PrismaOrderIntakeRepository extends OrderIntakeRepository {
  constructor(
    private readonly db: PrismaService,
    private readonly billing: BillingFacade,
  ) {
    super();
  }

  override async findReplay(
    client: OrderSellerPrincipal,
    key: string,
    input: OrderIntakeInput,
  ): Promise<OrderAccepted | null> {
    return this.db.withOrcaActor(client, async (tx) => {
      const saved = await tx.idempotencyKey.findUnique({
        where: {
          tenantId_scope_key: {
            tenantId: client.tenantId,
            scope: ORDER_INGEST_SCOPE,
            key,
          },
        },
      });
      if (!saved) return null;
      if (saved.requestHash !== hashOrderPayload(input))
        throw orderIntakeError(
          'ORDERS.IDEMPOTENCY_CONFLICT',
          'CONFLICT',
          'This reference already has different order data.',
        );
      const body = saved.responseBody;
      if (
        body &&
        typeof body === 'object' &&
        !Array.isArray(body) &&
        typeof body['orderId'] === 'string' &&
        body['status'] === 'RECEIVED'
      )
        return { orderId: body['orderId'], status: 'RECEIVED', replayed: true };
      throw orderIntakeError(
        'ORDERS.IDEMPOTENCY_CONFLICT',
        'CONFLICT',
        'The stored request is not complete.',
      );
    });
  }

  override async accept(
    client: OrderIntakePrincipal,
    key: string,
    input: OrderIntakeInput,
  ): Promise<OrderAccepted> {
    const hash = hashOrderPayload(input);
    try {
      return await this.db.$transaction(async (tx) => {
        if ('actorScope' in client) {
          await PrismaService.applyOrcaContext(tx, client);
        } else {
          // CHANNEL is an integration principal, never a fabricated seller user or staff role.
          await tx.$queryRaw`SELECT set_config('app.actor_scope', 'CHANNEL', true),
          set_config('app.current_tenant', ${client.tenantId}, true),
          set_config('app.api_key_id', ${client.apiKeyId}, true),
          set_config('app.seller_user', '', true), set_config('app.platform_user', '', true),
          set_config('app.orca_action', 'orders.create', true),
          set_config('app.warehouse', '', true), set_config('app.system_job', '', true)`;
        }
        // Serialize all intake for the same seller; covers both request-key and external-code races.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${client.tenantId}, 0))`;
        const saved = await tx.idempotencyKey.findUnique({
          where: {
            tenantId_scope_key: {
              tenantId: client.tenantId,
              scope: ORDER_INGEST_SCOPE,
              key,
            },
          },
        });
        if (saved) {
          if (saved.requestHash !== hash)
            throw orderIntakeError(
              'ORDERS.IDEMPOTENCY_CONFLICT',
              'CONFLICT',
              'This idempotency key was used with another payload.',
            );
          const body = saved.responseBody;
          if (
            body &&
            typeof body === 'object' &&
            !Array.isArray(body) &&
            typeof body['orderId'] === 'string' &&
            body['status'] === 'RECEIVED'
          ) {
            return {
              orderId: body['orderId'],
              status: 'RECEIVED',
              replayed: true,
            };
          }
          throw orderIntakeError(
            'ORDERS.IDEMPOTENCY_CONFLICT',
            'CONFLICT',
            'The stored request is not complete.',
          );
        }
        // Lifecycle/receipts take the seller row before the finance lock. Keep
        // that order so concurrent closure cannot deadlock with intake FK checks.
        await tx.$queryRaw`SELECT id FROM tenants WHERE id=${client.tenantId}::uuid FOR KEY SHARE`;
        const seller = await tx.tenant.findFirst({
          where: { id: client.tenantId, status: 'ACTIVE', deletedAt: null },
          select: { serviceStatus: true },
        });
        if (!seller || seller.serviceStatus !== 'ACTIVE')
          throw orderIntakeError(
            'ORDERS.SELLER_NOT_ACTIVE',
            'AUTHORIZATION',
            'Activate seller service before submitting new orders.',
          );
        if (!(await this.billing.canAcceptOrder(client.tenantId, tx)))
          throw orderIntakeError(
            'ORDERS.PAYMENT_REQUIRED',
            'BUSINESS_RULE',
            'Settle overdue charges on the payment page before submitting new orders.',
            { paymentPath: '/billing' },
          );
        const products = await tx.product.findMany({
          where: {
            tenantId: client.tenantId,
            id: { in: input.items.map((item) => item.productId) },
            isActive: true,
            deletedAt: null,
            weightG: { gt: 0 },
            lengthCm: { gt: 0 },
            widthCm: { gt: 0 },
            heightCm: { gt: 0 },
          },
          select: { id: true, sku: true, name: true, declaredValue: true },
        });
        if (products.length !== input.items.length)
          throw orderIntakeError(
            'ORDERS.INVALID_PRODUCT',
            'VALIDATION',
            'One or more products are unavailable in this seller catalog.',
          );
        const direct = input.collectionAmount !== undefined;
        const resolvedItems = input.items.map((item) => {
          if (!direct) return item;
          const product = products.find(
            (product) => product.id === item.productId,
          );
          if (
            !product ||
            !product.declaredValue.isInteger() ||
            product.declaredValue.lte(0)
          )
            throw orderIntakeError(
              'ORDERS.INVALID_DECLARED_VALUE',
              'VALIDATION',
              'Set a positive whole-VND declared SKU value before direct collection intake.',
            );
          return { ...item, unitPrice: product.declaredValue.toFixed(0) };
        });
        const total = resolvedItems.reduce(
          (amount, item) =>
            amount.plus(new Prisma.Decimal(item.unitPrice).mul(item.qty)),
          new Prisma.Decimal(0),
        );
        if (total.gt('999999999999'))
          throw orderIntakeError(
            'ORDERS.AMOUNT_OUT_OF_RANGE',
            'VALIDATION',
            'Order total exceeds the supported VND range.',
          );
        const id = randomUUID();
        const {
          items: unusedItems,
          paymentBreakdown,
          collectionAmount,
          excelShipPolicy,
          ...header
        } = input;
        void unusedItems;
        await tx.order.create({
          data: {
            ...header,
            ...(direct
              ? {
                  collectionMode: 'DIRECT',
                  codAmount: collectionAmount,
                  declaredValue: input.declaredValue ?? total,
                  customerShippingFee: '0',
                  shippingFeePayer: 'SENDER',
                }
              : {}),
            ...(paymentBreakdown ?? {}),
            ...(excelShipPolicy
              ? {
                  excelShipPolicy: excelShipPolicy.mode,
                  ...(excelShipPolicy.mode === 'CUSTOMER_CARRIER_QUOTE'
                    ? { shippingChargeAmount: null, shippingPaidAmount: null }
                    : {}),
                }
              : {}),
            id,
            tenantId: client.tenantId,
            totalAmount: total,
          },
          select: { id: true },
        });
        // Composite seller/order/product FKs are supplied explicitly in the same transaction.
        await tx.orderItem.createMany({
          data: resolvedItems.map((item) => {
            const product = products.find(
              (product) => product.id === item.productId,
            );
            if (!product) throw new Error('Validated order product missing.');
            const declaredCostSnapshotVnd =
              product.declaredValue.isInteger() && product.declaredValue.gt(0)
                ? product.declaredValue.toFixed(0)
                : null;
            return {
              ...item,
              skuSnapshot: product.sku,
              productNameSnapshot: product.name,
              declaredCostSnapshotVnd,
              orderId: id,
              tenantId: client.tenantId,
            };
          }),
        });
        if ('actorScope' in client) {
          await tx.orderStatusHistory.createMany({
            data: [
              {
                tenantId: client.tenantId,
                orderId: id,
                toStatus: 'RECEIVED',
                actorScope: 'TENANT',
                changedBy: client.sellerUserId,
                systemReference: key,
              },
            ],
          });
        }
        const accepted: OrderAccepted = { orderId: id, status: 'RECEIVED' };
        await tx.idempotencyKey.create({
          data: {
            tenantId: client.tenantId,
            scope: ORDER_INGEST_SCOPE,
            key,
            requestHash: hash,
            responseStatus: 202,
            responseBody: { ...accepted },
            expiresAt: new Date('9999-12-31T00:00:00Z'),
          },
        });
        await tx.outboxEvent.createMany({
          data: [
            {
              id: randomUUID(),
              tenantId: client.tenantId,
              aggregateType: 'order',
              aggregateId: id,
              type: ORDER_RECEIVED_EVENT,
              payload: { version: 1, orderId: id, tenantId: client.tenantId },
            },
          ],
        });
        return accepted;
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw orderIntakeError(
          'ORDERS.DUPLICATE_EXTERNAL_CODE',
          'CONFLICT',
          'This seller already submitted that external order code.',
        );
      }
      throw error;
    }
  }
}
