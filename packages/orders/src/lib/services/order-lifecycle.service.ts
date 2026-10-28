import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { OrderAddressDirectory } from '@orca/catalog';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { orderIntakeError } from '../domain/order-intake.errors';
import type {
  OrderCorrectionDto,
  OrderTransitionView,
} from '../dto/order-lifecycle.dto';

@Injectable()
export class OrderLifecycleService {
  constructor(
    private readonly db: PrismaService,
    private readonly directory: OrderAddressDirectory,
  ) {}
  async transition(
    context: OrcaDatabaseContext,
    id: string,
    expectedVersion: number,
    action: 'CORRECTION' | 'REDISPATCH',
    correction?: OrderCorrectionDto,
  ): Promise<OrderTransitionView> {
    if (context.actorScope !== 'TENANT' || context.action !== 'orders.update')
      throw orderIntakeError(
        'ORDERS.FORBIDDEN',
        'AUTHORIZATION',
        'Seller Owner scope is required.',
      );
    if (correction) {
      if (
        !correction.recipientName.trim() ||
        correction.recipientAddress.trim().length < 5
      )
        throw orderIntakeError(
          'ORDERS.INVALID_CORRECTION',
          'VALIDATION',
          'Provide a recipient name and a complete delivery address.',
        );
      const divisions = await this.directory.get();
      if (
        !divisions.some(
          (d) =>
            d.type === 'WARD' &&
            d.code === correction.toWardCode &&
            d.parentCode === correction.toProvinceCode,
        )
      )
        throw orderIntakeError(
          'ORDERS.INVALID_ADDRESS',
          'VALIDATION',
          'Select a province and its ward.',
        );
    }
    return this.db.withOrcaActor(context, async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id=${id}::uuid AND tenant_id=${context.tenantId}::uuid FOR UPDATE`;
      const order = await tx.order.findFirst({
        where: { id, tenantId: context.tenantId },
      });
      if (!order)
        throw orderIntakeError(
          'ORDERS.NOT_FOUND',
          'NOT_FOUND',
          'Order not found.',
        );
      if (order.version !== expectedVersion)
        throw orderIntakeError(
          'ORDERS.STALE_VERSION',
          'CONFLICT',
          'Reload the order before continuing.',
        );
      const allowed =
        order.status === 'FAILED' && order.holdReason === 'VALIDATION_FAILED';
      if (!allowed)
        throw orderIntakeError(
          'ORDERS.INVALID_STATE',
          'CONFLICT',
          'This action is unavailable in the current order state.',
        );
      await PrismaService.applyOrcaContext(tx, {
        ...context,
        action: 'execution.read',
      });
      const children = await tx.fulfillmentOrder.count({
        where: { parentOrderId: id, tenantId: context.tenantId },
      });
      await PrismaService.applyOrcaContext(tx, context);
      if (children)
        throw orderIntakeError(
          'ORDERS.EXECUTION_EXISTS',
          'CONFLICT',
          'An order with fulfillment work cannot be corrected or confirmed.',
        );
      const status = action === 'REDISPATCH' ? 'RECEIVED' : 'FAILED';
      await tx.order.update({
        where: { id },
        data: {
          ...(correction
            ? {
                recipientName: correction.recipientName.trim(),
                recipientPhone: correction.recipientPhone,
                recipientAddress: correction.recipientAddress.trim(),
                toProvinceCode: correction.toProvinceCode,
                toWardCode: correction.toWardCode,
                toDistrictCode: null,
                addressNormalizedAt: null,
              }
            : {}),
          status,
          holdReason: action === 'CORRECTION' ? 'VALIDATION_FAILED' : null,
          version: { increment: 1 },
        },
      });
      await tx.orderStatusHistory.createMany({
        data: [
          {
            id: randomUUID(),
            tenantId: context.tenantId,
            orderId: id,
            fromStatus: order.status,
            toStatus: status,
            actorScope: 'TENANT',
            changedBy: context.sellerUserId,
            reason: action,
          },
        ],
      });
      if (action !== 'CORRECTION')
        await this.event(tx, context.tenantId, id, 'order.received');
      return { id, status, version: order.version + 1 };
    });
  }

  private async event(
    tx: Prisma.TransactionClient,
    tenantId: string,
    orderId: string,
    type: string,
  ): Promise<void> {
    await tx.outboxEvent.createMany({
      data: [
        {
          id: randomUUID(),
          tenantId,
          aggregateType: 'order',
          aggregateId: orderId,
          type,
          payload: { version: 1, orderId, tenantId },
        },
      ],
    });
  }
}
