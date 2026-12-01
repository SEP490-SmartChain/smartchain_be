import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { OrderAddressDirectory } from '@orca/catalog';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { RealtimeEventBusPort } from '@orca/shared';
import { orderIntakeError } from '../domain/order-intake.errors';
import type {
  OrderPolicyDto,
  OrderPolicyView,
  OrderPolicyTransitionView,
  SellerDispatchPolicyDto,
  SellerDispatchPolicyView,
} from '../dto/order-policy.dto';

@Injectable()
export class OrderPolicyService {
  constructor(
    private readonly db: PrismaService,
    private readonly directory: OrderAddressDirectory,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  async policy(context: OrcaDatabaseContext): Promise<OrderPolicyView> {
    return this.db.withOrcaActor(context, async (tx) => {
      const [row] = await tx.$queryRaw<
        { policy: OrderPolicyView }[]
      >`SELECT public.orca_order_policy() AS policy`;
      if (!row)
        throw orderIntakeError(
          'ORDERS.POLICY_UNAVAILABLE',
          'BUSINESS_RULE',
          'Order policy is unavailable.',
        );
      return row.policy;
    });
  }

  async savePolicy(
    context: OrcaDatabaseContext,
    input: OrderPolicyDto,
  ): Promise<OrderPolicyView> {
    return this.db.withOrcaActor(context, async (tx) => {
      const [row] = await tx.$queryRaw<
        { policy: OrderPolicyView | null }[]
      >`SELECT public.orca_save_order_policy(${input.expectedVersion}::integer,${input.holdRiskyCod},${input.holdCodMinAmount}) AS policy`;
      if (!row?.policy)
        throw orderIntakeError(
          'ORDERS.STALE_VERSION',
          'CONFLICT',
          'Reload the order policy before editing.',
        );
      return row.policy;
    });
  }

  async transition(
    context: OrcaDatabaseContext,
    id: string,
    expectedVersion: number,
    action: 'CONFIRM_HOLD',
    shipmentId?: string,
  ): Promise<OrderPolicyTransitionView> {
    if (context.actorScope !== 'TENANT' || context.action !== 'orders.update')
      throw orderIntakeError(
        'ORDERS.FORBIDDEN',
        'AUTHORIZATION',
        'Seller Owner scope is required.',
      );
    const transition = await this.db.withOrcaActor(context, async (tx) => {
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
      if (shipmentId) {
        const [result] = await tx.$queryRaw<
          { approved: boolean }[]
        >`SELECT public.orca_confirm_dispatch_auto_cod(${id}::uuid,${shipmentId}::uuid) AS approved`;
        if (!result?.approved)
          throw orderIntakeError(
            'ORDERS.INVALID_STATE',
            'CONFLICT',
            'Reload the order to review the current parcel collection.',
          );
        return { id, status: order.status, version: order.version };
      }
      const allowed =
        order.status === 'ON_HOLD' && order.holdReason === 'HOLD_RISKY_COD';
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
      const status = 'VALIDATED';
      await tx.order.update({
        where: { id },
        data: {
          status,
          holdReason: null,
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
      await this.event(tx, context.tenantId, id, 'order.validated');
      return { id, status, version: order.version + 1 };
    });
    void this.realtime
      ?.publishWakeup(shipmentId ? 'dispatch_relay' : 'allocation_relay')
      .catch(() => undefined);
    return transition;
  }

  async dispatchPolicy(
    context: OrcaDatabaseContext,
  ): Promise<SellerDispatchPolicyView> {
    return this.db.withOrcaActor(context, async (tx) => {
      const [row] = await tx.$queryRaw<
        { policy: SellerDispatchPolicyView }[]
      >`SELECT public.orca_seller_dispatch_policy() AS policy`;
      if (!row)
        throw orderIntakeError(
          'ORDERS.POLICY_UNAVAILABLE',
          'BUSINESS_RULE',
          'Dispatch policy is unavailable.',
        );
      return row.policy;
    });
  }

  async saveDispatchPolicy(
    context: OrcaDatabaseContext,
    input: SellerDispatchPolicyDto,
  ): Promise<SellerDispatchPolicyView> {
    return this.db.withOrcaActor(context, async (tx) => {
      const [row] = await tx.$queryRaw<
        { policy: SellerDispatchPolicyView | null }[]
      >`SELECT public.orca_save_seller_dispatch_policy(${input.expectedVersion}::integer, ${input.autoConfirm}) AS policy`;
      if (!row?.policy)
        throw orderIntakeError(
          'ORDERS.STALE_VERSION',
          'CONFLICT',
          'Reload the dispatch policy before editing.',
        );
      return row.policy;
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
