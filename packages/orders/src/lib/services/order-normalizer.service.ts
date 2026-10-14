import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { PrismaService } from '@smartchain/db';
import { OrderAddressDirectory } from '@smartchain/catalog';

import {
  ORDER_NORMALIZE_JOB,
  type NormalizeOrderJob,
} from '../domain/order-intake.types';

@Injectable()
export class OrderNormalizerService {
  constructor(
    private readonly db: PrismaService,
    private readonly directory: OrderAddressDirectory,
  ) {}

  async normalize(job: NormalizeOrderJob): Promise<void> {
    // Dependency failures must retry the job, never mark a valid address FAILED.
    // Fetch before acquiring the transaction/order lock.
    const divisions = await this.directory.get();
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
        const status = isValid ? 'VALIDATED' : 'FAILED';
        const now = new Date();
        await tx.order.updateMany({
          where: { id: order.id, tenantId: job.tenantId, status: 'RECEIVED' },
          data: {
            status,
            holdReason: isValid ? null : 'VALIDATION_FAILED',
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
              reason: isValid ? 'ADDRESS_NORMALIZED' : 'VALIDATION_FAILED',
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
              type: isValid ? 'order.validated' : 'order.validation_failed',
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
  }
}
