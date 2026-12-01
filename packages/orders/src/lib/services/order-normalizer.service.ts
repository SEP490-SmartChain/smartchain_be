import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';

import { PrismaService } from '@orca/db';
import { OrderAddressDirectory } from '@orca/catalog';
import { RealtimeEventBusPort } from '@orca/shared';

import {
  ORDER_NORMALIZE_JOB,
  type NormalizeOrderJob,
} from '../domain/order-intake.types';

@Injectable()
export class OrderNormalizerService {
  constructor(
    private readonly db: PrismaService,
    private readonly directory: OrderAddressDirectory,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  async normalize(job: NormalizeOrderJob): Promise<void> {
    // Dependency failures must retry the job, never mark a valid address FAILED.
    // Fetch before acquiring the transaction/order lock.
    const divisions = await this.directory.get();
    let validated = false;
    await this.db.withSystemJobContext(
      ORDER_NORMALIZE_JOB,
      'orders.update',
      async (tx) => {
        // Stable lock serializes duplicate queue deliveries and order state transitions.
        await tx.$queryRaw`SELECT id FROM orders WHERE id = ${job.orderId}::uuid AND tenant_id = ${job.tenantId}::uuid FOR UPDATE`;
        const order = await tx.order.findFirst({
          where: { id: job.orderId, tenantId: job.tenantId },
          select: {
            id: true,
            status: true,
            toProvinceCode: true,
            toWardCode: true,
          },
        });
        if (!order || order.status !== 'RECEIVED') return;
        const province = divisions.find(
          (division) =>
            division.code === order.toProvinceCode &&
            division.type === 'PROVINCE',
        );
        const ward = divisions.find(
          (division) =>
            division.code === order.toWardCode &&
            division.type === 'WARD' &&
            division.parentCode === province?.code,
        );
        const isValid = Boolean(province && ward);
        const [risk] = isValid
          ? await tx.$queryRaw<
              { held: boolean }[]
            >`SELECT public.orca_order_requires_cod_hold(${order.id}::uuid) AS held`
          : [];
        const held = risk?.held === true;
        const status = !isValid ? 'FAILED' : held ? 'ON_HOLD' : 'VALIDATED';
        validated = status === 'VALIDATED';
        const now = new Date();
        await tx.order.updateMany({
          where: { id: order.id, tenantId: job.tenantId, status: 'RECEIVED' },
          data: {
            status,
            holdReason: !isValid
              ? 'VALIDATION_FAILED'
              : held
                ? 'HOLD_RISKY_COD'
                : null,
            ...(isValid
              ? {
                  addressNormalizedAt: now,
                  validatedAt: now,
                  toDistrictCode: null,
                }
              : {}),
            version: { increment: 1 },
          },
        });
        await tx.orderStatusHistory.createMany({
          data: [
            {
              id: randomUUID(),
              tenantId: job.tenantId,
              orderId: order.id,
              fromStatus: 'RECEIVED',
              toStatus: status,
              actorScope: 'SYSTEM',
              systemReference: job.eventId,
              reason: !isValid
                ? 'VALIDATION_FAILED'
                : held
                  ? 'HOLD_RISKY_COD'
                  : 'ADDRESS_NORMALIZED',
            },
          ],
        });
        await tx.outboxEvent.createMany({
          data: [
            {
              id: randomUUID(),
              tenantId: job.tenantId,
              aggregateType: 'order',
              aggregateId: order.id,
              type: !isValid
                ? 'order.validation_failed'
                : held
                  ? 'order.on_hold'
                  : 'order.validated',
              payload: {
                version: 1,
                orderId: order.id,
                tenantId: job.tenantId,
                ...(isValid ? {} : { code: 'VALIDATION_FAILED' }),
              },
            },
          ],
        });
      },
      { tenantId: job.tenantId, jobId: job.orderId },
    );
    void this.realtime?.publishWakeup('outbox_realtime').catch(() => undefined);
    if (validated) {
      void this.realtime
        ?.publishWakeup('allocation_relay')
        .catch(() => undefined);
    }
  }
}
