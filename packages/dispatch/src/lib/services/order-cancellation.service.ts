import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { DispatchCarrierDirectory } from '@orca/catalog';
import {
  PrismaService,
  type OrcaDatabaseContext,
  type OrcaSystemRlsContext,
} from '@orca/db';
import { InventoryFacade } from '@orca/inventory';
import { ApplicationError, RealtimeEventBusPort } from '@orca/shared';

import { parseDispatchSnapshot } from '../domain/dispatch-snapshot';
import type {
  CancelOrderDto,
  CancellationView,
  CancellationCandidatesQueryDto,
  CancellationCandidatesView,
} from '../dto/order-cancel.dto';
import { CarrierBookingClient } from '../ports/carrier-booking.client';

interface CancelJob {
  order_id: string;
  tenant_id: string;
  lease_token: string;
}
function failure(code: string): ApplicationError {
  return new ApplicationError({
    category:
      code === 'FORBIDDEN'
        ? 'AUTHORIZATION'
        : code === 'NOT_FOUND'
          ? 'NOT_FOUND'
          : 'CONFLICT',
    code: `ORDERS.${code}`,
    message: 'Reload the cancellation state and follow its required action.',
    messageKey: 'common.conflict',
  });
}
@Injectable()
export class OrderCancellationService {
  constructor(
    private readonly db: PrismaService,
    private readonly inventory: InventoryFacade,
    private readonly directory: DispatchCarrierDirectory,
    private readonly client: CarrierBookingClient,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  async request(
    context: OrcaDatabaseContext,
    id: string,
    input: CancelOrderDto,
  ): Promise<CancellationView> {
    const view = await this.db.withOrcaActor(context, async (tx) => {
      const [r] = await tx.$queryRaw<
        { result: CancellationView & { error?: string } }[]
      >`SELECT public.orca_request_order_cancel(${id}::uuid,${input.operationId}::uuid,${input.expectedVersion}::integer,${input.reason.trim()}) AS result`;
      if (!r || r.result.error) throw failure(r?.result.error ?? 'NOT_FOUND');
      return r.result;
    });
    const warehouseId = (
      view as CancellationView & { readonly warehouseId?: string | null }
    ).warehouseId;
    const tenantId =
      context.actorScope === 'TENANT'
        ? context.tenantId
        : (view as CancellationView & { readonly tenantId?: string | null })
            .tenantId;
    void this.realtime
      ?.emitDomainSignal({
        dedupKey: `order-cancel-req:${id}:${input.operationId}`,
        topic: 'order.cancellation_requested',
        tenantId: tenantId ?? null,
        warehouseId: warehouseId ?? context.warehouseId ?? null,
        payload: {
          orderId: id,
          reason: input.reason.trim(),
          status: view.status,
        },
      })
      .catch(() => undefined);
    void this.realtime?.publishWakeup('outbox_realtime').catch(() => undefined);
    return view;
  }
  async candidates(
    context: OrcaDatabaseContext,
    query: CancellationCandidatesQueryDto,
  ): Promise<CancellationCandidatesView> {
    return this.db.withOrcaActor(context, async (tx) => {
      const [row] = await tx.$queryRaw<
        { result: CancellationCandidatesView }[]
      >`SELECT public.orca_cancellation_candidates(${query.search?.trim() ?? null},${query.cursor ?? null}::uuid) AS result`;
      if (!row) throw failure('FORBIDDEN');
      return row.result;
    });
  }
  async status(
    context: OrcaDatabaseContext,
    id: string,
  ): Promise<CancellationView> {
    return this.db.withOrcaActor(context, async (tx) => {
      const [r] = await tx.$queryRaw<
        { result: CancellationView & { error?: string } }[]
      >`SELECT public.orca_order_cancel_status(${id}::uuid) AS result`;
      if (!r || r.result.error) throw failure(r?.result.error ?? 'NOT_FOUND');
      return r.result;
    });
  }
  async sweep(): Promise<void> {
    const jobs = await this.db.withSystemJobContext(
      'cancellation_relay',
      'outbox.read',
      (tx) =>
        tx.$queryRaw<
          CancelJob[]
        >`SELECT * FROM public.orca_claim_cancellations()`,
    );
    for (const job of jobs) {
      try {
        await this.process(job);
      } catch (error: unknown) {
        const code =
          error instanceof ApplicationError
            ? error.code
            : 'ORDERS.CANCELLATION_RETRY_REQUIRED';
        await this.db.withSystemJobContext(
          'cancellation_relay',
          'outbox.read',
          (tx) =>
            tx.$executeRaw`SELECT public.orca_defer_cancellation(${job.order_id}::uuid,${job.lease_token}::uuid,${code})`,
        );
      }
    }
  }
  private context(job: CancelJob): OrcaSystemRlsContext {
    return {
      actorScope: 'SYSTEM',
      systemJob: 'order_cancellation',
      jobId: job.order_id,
      tenantId: job.tenant_id,
      action: 'inventory.update',
    };
  }
  private async owned(
    tx: Prisma.TransactionClient,
    job: CancelJob,
  ): Promise<void> {
    const [row] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT public.orca_cancel_lease(${job.order_id}::uuid,${job.lease_token}::uuid) AS allowed`;
    if (!row?.allowed) throw failure('STALE_CANCELLATION_LEASE');
  }
  async process(job: CancelJob): Promise<void> {
    const context = this.context(job);
    const shipments = await this.db.withOrcaContext(context, async (tx) => {
      await this.owned(tx, job);
      return tx.shipment.findMany({
        where: {
          tenantId: job.tenant_id,
          active: true,
          fulfillmentOrder: { parentOrderId: job.order_id },
        },
        orderBy: { id: 'asc' },
      });
    });
    for (const shipment of shipments) {
      if (shipment.leaseUntil && shipment.leaseUntil > new Date())
        throw failure('BOOKING_IN_PROGRESS');
      let confirmed = true;
      if (!['INTENT', 'CANCELLED', 'FAILED'].includes(shipment.bookingState)) {
        if (
          !shipment.carrierAccountId ||
          !shipment.warehouseId ||
          !shipment.packingRecordId ||
          !shipment.bookingRef
        )
          throw failure('BOOKING_REFERENCE_REQUIRED');
        const snapshot = parseDispatchSnapshot(shipment.dispatchSnapshot);
        const account = await this.directory.resolve(
          {
            actorScope: 'SYSTEM',
            systemJob: 'dispatch_booking',
            jobId: shipment.packingRecordId,
            tenantId: job.tenant_id,
            action: 'shipment.read',
          },
          shipment.carrierAccountId,
          shipment.warehouseId,
          snapshot.environment,
        );
        const resolution = await this.client.resolve(
          account,
          shipment.bookingRef,
        );
        if (resolution.kind === 'UNRESOLVED') confirmed = false;
        else if (resolution.kind === 'FOUND') {
          try {
            await this.client.cancel(
              account,
              resolution.trackingNumber,
              shipment.bookingRef,
            );
          } catch {
            confirmed = false;
          }
        }
      }
      await this.db.withOrcaContext(context, async (tx) => {
        await this.owned(tx, job);
        await tx.shipment.update({
          where: { id: shipment.id },
          data: confirmed
            ? {
                bookingState: 'CANCELLED',
                active: false,
                cancelledAt: new Date(),
                leaseToken: null,
                leaseUntil: null,
                version: { increment: 1 },
              }
            : {
                bookingState: 'CANCEL_UNKNOWN',
                failureCode: 'ORDERS.CARRIER_CANCEL_UNVERIFIED',
                version: { increment: 1 },
              },
        });
      });
      if (!confirmed) throw failure('CARRIER_CANCEL_UNVERIFIED');
    }
    await this.inventory.transaction(context, async (tx) => {
      await this.owned(tx, job);
      const parcels = await tx.fulfillmentOrder.findMany({
        where: { tenantId: job.tenant_id, parentOrderId: job.order_id },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          warehouseId: true,
          handedOverAt: true,
          status: true,
        },
      });
      if (parcels.some((p) => p.handedOverAt || p.status === 'HANDED_OVER'))
        throw failure('ALREADY_HANDED_OVER');
      if (
        await tx.shipment.count({
          where: {
            tenantId: job.tenant_id,
            fulfillmentOrderId: { in: parcels.map((p) => p.id) },
            active: true,
          },
        })
      )
        throw failure('CARRIER_CANCEL_UNVERIFIED');
      await tx.$executeRaw`SELECT public.orca_detach_cancellation_manifests(${job.order_id}::uuid,${job.lease_token}::uuid)`;
      for (const parcel of parcels) {
        await tx.fulfillmentOrder.update({
          where: { id: parcel.id },
          data: { status: 'CANCELLED', version: { increment: 1 } },
        });
        const holds = await tx.inventoryReservation.findMany({
          where: {
            tenantId: job.tenant_id,
            fulfillmentOrderId: parcel.id,
            status: { in: ['ACTIVE', 'PICK_ASSIGNED'] },
          },
          orderBy: { stockId: 'asc' },
          select: { id: true },
        });
        for (const hold of holds)
          await this.inventory.release(
            {
              tenantId: job.tenant_id,
              warehouseId: parcel.warehouseId,
              reservationId: hold.id,
              reason: 'CANCEL',
              operationKey: `cancel:${job.order_id}:${hold.id}`,
            },
            context,
            tx,
          );
        const picks = await tx.pickConfirmation.findMany({
          where: {
            tenantId: job.tenant_id,
            orcaFulfillmentItemLot: {
              orcaFulfillmentItem: { fulfillmentOrderId: parcel.id },
            },
          },
          select: {
            id: true,
            qty: true,
            warehouseId: true,
            orcaFulfillmentItemLot: {
              select: { lotId: true, binId: true, stockId: true },
            },
          },
        });
        for (const pick of picks) {
          const source = pick.orcaFulfillmentItemLot;
          const operationKey = `cancel-putback:${pick.id}`;
          if (
            !(await tx.putawayTask.findFirst({
              where: { tenantId: job.tenant_id, operationKey },
              select: { id: true },
            }))
          )
            await tx.putawayTask.create({
              data: {
                id: randomUUID(),
                tenantId: job.tenant_id,
                warehouseId: pick.warehouseId,
                taskKind: 'PUTBACK',
                sourceRefType: 'PICK_CONFIRMATION',
                sourceRefId: pick.id,
                pickConfirmationId: pick.id,
                sourceStockId: source.stockId,
                lotId: source.lotId,
                toBinId: source.binId,
                qty: pick.qty,
                confirmedQty: 0,
                status: 'OPEN',
                operationKey,
              },
            });
        }
      }
      await tx.$executeRaw`SELECT public.orca_finish_cancellation(${job.order_id}::uuid,${job.lease_token}::uuid)`;
    });
  }
}
