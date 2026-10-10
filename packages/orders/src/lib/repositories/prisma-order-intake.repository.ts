import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@smartchain/db';

import { orderIntakeError } from '../domain/order-intake.errors';
import { hashOrderPayload } from '../domain/order-payload-hash';
import {
  ORDER_INGEST_SCOPE,
  ORDER_RECEIVED_EVENT,
  type OrderAccepted,
  type OrderChannelPrincipal,
  type OrderIntakeInput,
} from '../domain/order-intake.types';
import { OrderIntakeRepository } from './order-intake.repository';

@Injectable()
export class PrismaOrderIntakeRepository extends OrderIntakeRepository {
  constructor(private readonly db: PrismaService) {
    super();
  }

  override async accept(
    client: OrderChannelPrincipal,
    key: string,
    input: OrderIntakeInput,
  ): Promise<OrderAccepted> {
    const hash = hashOrderPayload(input);
    try {
      return await this.db.$transaction(async (tx) => {
        // CHANNEL is an integration principal, never a fabricated seller user or staff role.
        await tx.$queryRaw`SELECT set_config('app.actor_scope', 'CHANNEL', true),
          set_config('app.current_tenant', ${client.tenantId}, true),
          set_config('app.api_key_id', ${client.apiKeyId}, true),
          set_config('app.seller_user', '', true), set_config('app.platform_user', '', true),
          set_config('app.orca_action', 'orders.create', true)`;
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
            return { orderId: body['orderId'], status: 'RECEIVED' };
          }
          throw orderIntakeError(
            'ORDERS.IDEMPOTENCY_CONFLICT',
            'CONFLICT',
            'The stored request is not complete.',
          );
        }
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
        const products = await tx.product.count({
          where: {
            tenantId: client.tenantId,
            id: { in: input.items.map((item) => item.productId) },
            isActive: true,
            deletedAt: null,
          },
        });
        if (products !== input.items.length)
          throw orderIntakeError(
            'ORDERS.INVALID_PRODUCT',
            'VALIDATION',
            'One or more products are unavailable in this seller catalog.',
          );
        const total = input.items.reduce(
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
        const { items, ...header } = input;
        await tx.order.create({
          data: {
            ...header,
            id,
            tenantId: client.tenantId,
            totalAmount: total,
          },
          select: { id: true },
        });
        // Composite seller/order/product FKs are supplied explicitly in the same transaction.
        await tx.orderItem.createMany({
          data: items.map((item) => ({
            ...item,
            orderId: id,
            tenantId: client.tenantId,
          })),
        });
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
