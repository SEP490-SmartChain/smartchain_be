import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { ApplicationError, RealtimeEventBusPort } from '@orca/shared';

import { InventoryClock } from '../adapters/inventory-clock';
import { asnError } from '../domain/asn.errors';

export interface AsnArrival {
  asnId: string;
  asnCode: string;
  warehouseId: string;
  receiptId: string;
  arrivedAt: Date;
  version: number;
}

/** UC-37 only: arrival opens a receipt; declared goods never become stock here. */
@Injectable()
export class AsnArrivalService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  async checkIn(
    id: string,
    version: number,
    context: OrcaRlsContext,
  ): Promise<AsnArrival> {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.action !== 'asn_arrival.create' ||
      !context.warehouseId
    ) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'INBOUND.ARRIVAL_FORBIDDEN',
        message: 'Assigned warehouse Staff access is required.',
      });
    }
    if (!Number.isInteger(version) || version < 1 || version > 2_147_483_647) {
      throw asnError('INVALID_LINE', 'A valid ASN version is required.');
    }
    const warehouseId = context.warehouseId;
    try {
      return await this.db
        .withOrcaContext(context, async (tx) => {
          await tx.$executeRaw`SET LOCAL lock_timeout='3s'`;
          // One parent lock serializes arrival against seller cancellation and other scans.
          await tx.$queryRaw`SELECT id FROM inbound_shipments WHERE id=${id}::uuid AND warehouse_id=${warehouseId}::uuid FOR UPDATE`;
          const asn = await tx.inboundShipment.findFirst({
            where: { id, warehouseId },
          });
          if (!asn)
            throw asnError('NOT_FOUND', 'ASN was not found in this warehouse.');
          if (asn.status === 'DRAFT' || asn.status === 'CANCELLED')
            throw asnError(
              'INVALID_STATE',
              'Only submitted notices can check in.',
            );
          const operationKey = `asn-arrival:${id}`;
          const prior = await tx.inboundReceipt.findFirst({
            where: {
              tenantId: asn.tenantId,
              inboundShipmentId: id,
              warehouseId,
              operationKey,
            },
          });
          if (prior && asn.arrivedAt)
            return {
              asnId: id,
              asnCode: asn.asnCode,
              warehouseId,
              receiptId: prior.id,
              arrivedAt: asn.arrivedAt,
              version: asn.version,
            };
          if (asn.status !== 'SUBMITTED')
            throw asnError(
              'INVALID_STATE',
              'ASN arrival has no compatible receipt.',
            );
          if (asn.version !== version)
            throw asnError(
              'VERSION_CONFLICT',
              'ASN changed. Reload before checking in.',
            );
          const arrivedAt = this.clock.now();
          const changed = await tx.inboundShipment.update({
            where: { id },
            data: { status: 'ARRIVED', arrivedAt, version: { increment: 1 } },
          });
          const receipt = await tx.inboundReceipt.create({
            data: {
              tenantId: asn.tenantId,
              inboundShipmentId: id,
              warehouseId,
              receivedByPlatformUserId: context.platformUserId,
              operationKey,
              startedAt: arrivedAt,
            },
          });
          await tx.outboxEvent.create({
            data: {
              id: randomUUID(),
              ownerScope: 'TENANT',
              tenantId: asn.tenantId,
              warehouseId,
              aggregateType: 'asn',
              aggregateId: id,
              type: 'asn.arrived',
              payload: {
                version: 1,
                asnId: id,
                receiptId: receipt.id,
                actorUserId: context.platformUserId,
                arrivedAt: arrivedAt.toISOString(),
              },
            },
          });
          return {
            asnId: id,
            asnCode: asn.asnCode,
            warehouseId,
            receiptId: receipt.id,
            arrivedAt,
            version: changed.version,
          };
        })
        .then((res) => {
          void this.realtime
            ?.publishWakeup('outbox_realtime')
            .catch(() => undefined);
          return res;
        });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2034' ||
          (error.code === 'P2010' &&
            ['55P03', '40P01', '40001'].includes(String(error.meta?.['code']))))
      ) {
        throw asnError(
          'VERSION_CONFLICT',
          'ASN is being changed. Retry the same check-in.',
        );
      }
      throw error;
    }
  }
}
