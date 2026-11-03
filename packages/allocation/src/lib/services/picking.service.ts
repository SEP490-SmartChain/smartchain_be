import { createHash, randomUUID } from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { EvidenceStorage, UploadRateLimiter } from '@orca/shared';
import { Prisma } from '@prisma/client';
import {
  PrismaService,
  type OrcaPlatformRlsContext,
  type OrcaRlsContext,
} from '@orca/db';
import { InventoryFacade, PickShortageInventoryService } from '@orca/inventory';
import { pickError, validatePickScan } from '../domain/pick-scan';
import { newPickEvidence, pickEvidenceObject } from '../domain/pick-evidence';
import type {
  PickWaveDto,
  PickScanDto,
  PickShortDto,
  PickReplacementDto,
} from '../dto/picking.dto';

const LINE_SELECT = {
  id: true,
  tenantId: true,
  warehouseId: true,
  version: true,
  allocatedQty: true,
  pickedQty: true,
  pickWaveId: true,
  productId: true,
  stockId: true,
  orcaBin: { select: { code: true } },
  orcaProduct: { select: { sku: true, name: true } },
  orcaLot: { select: { lotCode: true } },
  orcaPickWave: { select: { assignedToPlatformUserId: true, status: true } },
  orcaInventoryReservationFulfillmentItemLotId: {
    where: {
      status: {
        in: ['PICK_ASSIGNED', 'CONSUMED'] as ('PICK_ASSIGNED' | 'CONSUMED')[],
      },
    },
    select: { id: true, qty: true, consumedQty: true, status: true },
  },
  orcaFulfillmentItem: {
    select: {
      id: true,
      fulfillmentOrderId: true,
      fulfillmentOrder: { select: { status: true, parentOrderId: true } },
    },
  },
} satisfies Prisma.FulfillmentItemLotSelect;

@Injectable()
export class PickingService {
  constructor(
    private readonly db: PrismaService,
    private readonly inventory: InventoryFacade,
    private readonly shortInventory: PickShortageInventoryService,
    @Optional() private readonly evidenceStorage?: EvidenceStorage,
    @Optional() private readonly evidenceLimiter?: UploadRateLimiter,
  ) {}

  private async evidenceScope(
    lineId: string,
    context: OrcaRlsContext,
    read = false,
  ) {
    this.scope(context, read ? 'execution.read' : 'inventory.update');
    return this.db.withOrcaContext(context, async (tx) => {
      const manager = await this.role(tx, context, false, !read);
      const line = await this.line(tx, lineId, context, read && manager);
      if (
        !read &&
        !line.orcaInventoryReservationFulfillmentItemLotId.some(
          (r) => r.status === 'PICK_ASSIGNED' && r.qty > r.consumedQty,
        )
      )
        throw pickError(
          'NOT_ASSIGNED',
          'An unpicked assigned quantity is required.',
        );
      return {
        tenantId: line.tenantId,
        warehouseId: context.warehouseId,
        lineId,
        actorId: context.platformUserId,
      };
    });
  }
  async presignEvidence(
    lineId: string,
    input: { contentType: string; fileSizeBytes: number; sha256: string },
    context: OrcaRlsContext,
  ) {
    const scope = await this.evidenceScope(lineId, context);
    if (!this.evidenceStorage || !this.evidenceLimiter)
      throw pickError(
        'EVIDENCE_UNAVAILABLE',
        'Evidence storage is unavailable.',
      );
    const object = newPickEvidence(scope, input);
    if (
      !(await this.evidenceLimiter.consume(scope.tenantId, scope.actorId))
        .isAllowed
    )
      throw pickError(
        'EVIDENCE_RATE_LIMITED',
        'Wait before uploading another image.',
      );
    return {
      evidenceKey: object.objectKey,
      upload: await this.evidenceStorage.signUpload(object),
    };
  }
  async confirmEvidence(lineId: string, key: string, context: OrcaRlsContext) {
    const scope = await this.evidenceScope(lineId, context);
    if (!this.evidenceStorage)
      throw pickError(
        'EVIDENCE_UNAVAILABLE',
        'Evidence storage is unavailable.',
      );
    await this.evidenceStorage.verify(pickEvidenceObject(key, scope));
    return { evidenceKey: key, verified: true };
  }
  async downloadEvidence(lineId: string, key: string, context: OrcaRlsContext) {
    const scope = await this.evidenceScope(lineId, context, true);
    if (!this.evidenceStorage)
      throw pickError(
        'EVIDENCE_UNAVAILABLE',
        'Evidence storage is unavailable.',
      );
    pickEvidenceObject(key, scope, false);
    const allowed = await this.db.withOrcaContext(context, async (tx) => {
      const rows = await tx.operationalException.findMany({
        where: {
          aggregateId: lineId,
          warehouseId: scope.warehouseId,
          reasonCode: 'PICK_SHORT',
        },
        select: { evidenceRefs: true },
        take: 100,
      });
      return rows.some((row) => {
        const value = row.evidenceRefs;
        if (!value || typeof value !== 'object' || Array.isArray(value))
          return false;
        const reported = value['reported'];
        return (
          value['evidenceKey'] === key ||
          (reported &&
            typeof reported === 'object' &&
            !Array.isArray(reported) &&
            reported['evidenceKey'] === key)
        );
      });
    });
    if (!allowed)
      throw pickError(
        'INVALID_EVIDENCE',
        'This image is not attached to this pick shortage.',
        'AUTHORIZATION',
      );
    return this.evidenceStorage.signDownload(key);
  }

  async list(context: OrcaRlsContext, cursor?: string) {
    this.scope(context, 'execution.read');
    return this.db.withOrcaContext(context, async (tx) => {
      const manager = await this.role(tx, context, false);
      const waves = await tx.pickWave.findMany({
        where: {
          warehouseId: context.warehouseId,
          ...(!manager
            ? { assignedToPlatformUserId: context.platformUserId }
            : {}),
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        select: {
          id: true,
          waveCode: true,
          cutoffAt: true,
          status: true,
          assignedToPlatformUserId: true,
          version: true,
        },
        orderBy: { id: 'asc' },
        take: 51,
      });
      return {
        items: waves.slice(0, 50),
        nextCursor: waves.length > 50 ? (waves[49]?.id ?? null) : null,
      };
    });
  }
  async lines(waveId: string, context: OrcaRlsContext, cursor?: string) {
    this.scope(context, 'execution.read');
    return this.db.withOrcaContext(context, async (tx) => {
      const manager = await this.role(tx, context, false);
      const wave = await tx.pickWave.findFirst({
        where: {
          id: waveId,
          warehouseId: context.warehouseId,
          ...(!manager
            ? { assignedToPlatformUserId: context.platformUserId }
            : {}),
        },
      });
      if (!wave)
        throw pickError(
          'NOT_FOUND',
          'Wave is outside this assignment.',
          'NOT_FOUND',
        );
      const anchor = cursor
        ? await tx.fulfillmentItemLot.findFirst({
            where: {
              id: cursor,
              pickWaveId: wave.id,
              warehouseId: context.warehouseId,
            },
            select: { id: true, orcaBin: { select: { code: true } } },
          })
        : null;
      if (cursor && !anchor)
        throw pickError(
          'NOT_FOUND',
          'Cursor is outside this wave.',
          'NOT_FOUND',
        );
      const page = await tx.fulfillmentItemLot.findMany({
        where: {
          pickWaveId: wave.id,
          warehouseId: context.warehouseId,
          ...(anchor
            ? {
                OR: [
                  { orcaBin: { code: { gt: anchor.orcaBin.code } } },
                  {
                    orcaBin: { code: anchor.orcaBin.code },
                    id: { gt: anchor.id },
                  },
                ],
              }
            : {}),
        },
        // A read page needs no write-side parcel/wave graph. Loading it per line
        // repeats RLS checks and can exhaust the transaction on a 500-line wave.
        select: {
          id: true,
          version: true,
          pickedQty: true,
          orcaBin: { select: { code: true } },
          orcaProduct: { select: { sku: true, name: true } },
          orcaLot: { select: { lotCode: true } },
          orcaInventoryReservationFulfillmentItemLotId: {
            where: { status: { in: ['PICK_ASSIGNED', 'CONSUMED'] } },
            select: { qty: true, consumedQty: true },
          },
        },
        orderBy: [{ orcaBin: { code: 'asc' } }, { id: 'asc' }],
        take: 501,
      });
      const rows = page.slice(0, 500);
      const shorts = await tx.operationalException.findMany({
        where: {
          warehouseId: context.warehouseId,
          aggregateType: 'pick_line',
          reasonCode: 'PICK_SHORT',
          aggregateId: { in: rows.map((r) => r.id) },
          status: 'OPEN',
        },
        select: { id: true, aggregateId: true, evidenceRefs: true },
      });
      return {
        id: wave.id,
        waveCode: wave.waveCode,
        status: wave.status,
        assigneeId: wave.assignedToPlatformUserId,
        nextCursor: page.length > 500 ? (rows[499]?.id ?? null) : null,
        lines: rows.map((row) => ({
          id: row.id,
          version: row.version,
          sku: row.orcaProduct.sku,
          productName: row.orcaProduct.name,
          binCode: row.orcaBin.code,
          lotCode: row.orcaLot.lotCode,
          pickedQty: row.pickedQty,
          remainingQty: row.orcaInventoryReservationFulfillmentItemLotId.reduce(
            (sum, r) => sum + r.qty - r.consumedQty,
            0,
          ),
          shortage: shorts.find((s) => s.aggregateId === row.id) ?? null,
        })),
      };
    });
  }
  async createWave(
    input: PickWaveDto,
    context: OrcaRlsContext,
    transaction?: Prisma.TransactionClient,
  ) {
    this.scope(context, 'execution.create');
    const run = async (tx: Prisma.TransactionClient) => {
      await this.role(tx, context, true);
      return this.operation(
        tx,
        context,
        input.clientScanId,
        'WAVE',
        input,
        async () => {
          const cutoff = new Date(input.cutoffAt);
          if (
            cutoff > new Date() ||
            cutoff < new Date(Date.now() - 7 * 86400000)
          )
            throw pickError(
              'INVALID_CUTOFF',
              'Choose a committed cut-off within the preceding week.',
              'VALIDATION',
            );
          const [staff] = await tx.$queryRaw<
            { allowed: boolean }[]
          >`SELECT public.orca_putaway_staff(${input.assigneeId}::uuid,${context.warehouseId}::uuid) AS allowed`;
          if (!staff?.allowed)
            throw pickError(
              'FORBIDDEN',
              'Choose active Staff assigned to this warehouse.',
              'AUTHORIZATION',
            );
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'pick-wave:' + context.warehouseId},0))`;
          const now = new Date();
          const selected = [];
          let selectedLines = 0;
          let after: { id: string; createdAt: Date } | undefined;
          selection: while (selected.length < 50) {
            const parcels = await tx.fulfillmentOrder.findMany({
              where: {
                warehouseId: context.warehouseId,
                status: 'STOCK_RESERVED',
                createdAt: { lte: cutoff },
                ...(after
                  ? {
                      OR: [
                        { createdAt: { gt: after.createdAt, lte: cutoff } },
                        { createdAt: after.createdAt, id: { gt: after.id } },
                      ],
                    }
                  : {}),
                // Filter before the limit; expired historical holds must not starve eligible work.
                inventoryReservations: {
                  some: {
                    status: 'ACTIVE',
                    expiresAt: { gt: now },
                    assignedAt: null,
                  },
                  none: {
                    OR: [
                      { status: 'ACTIVE', expiresAt: { lte: now } },
                      { status: { in: ['PICK_ASSIGNED', 'CONSUMED'] } },
                    ],
                  },
                },
              },
              select: { id: true, tenantId: true, createdAt: true },
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
              take: 50,
            });
            if (!parcels.length) break;
            for (const parcel of parcels) {
              after = parcel;
              if (!(await this.parentReady(tx, parcel.id))) continue;
              await tx.$queryRaw`SELECT id FROM fulfillment_orders WHERE id=${parcel.id}::uuid FOR UPDATE`;
              const current = await tx.fulfillmentOrder.findFirst({
                where: { id: parcel.id, status: 'STOCK_RESERVED' },
              });
              const holds = await tx.inventoryReservation.findMany({
                where: {
                  fulfillmentOrderId: parcel.id,
                  tenantId: parcel.tenantId,
                  warehouseId: context.warehouseId,
                  status: 'ACTIVE',
                },
                include: {
                  orcaFulfillmentItemLot: {
                    select: { fulfillmentItemId: true },
                  },
                },
                orderBy: { id: 'asc' },
              });
              if (
                !current ||
                !holds.length ||
                holds.some(
                  (h) =>
                    h.status !== 'ACTIVE' ||
                    !h.expiresAt ||
                    h.expiresAt <= now ||
                    !h.fulfillmentItemLotId,
                )
              )
                continue;
              const items = await tx.fulfillmentOrderItem.findMany({
                where: {
                  fulfillmentOrderId: parcel.id,
                  tenantId: parcel.tenantId,
                },
                select: { id: true, qty: true },
              });
              if (
                !items.length ||
                items.some(
                  (item) =>
                    holds.reduce(
                      (sum, h) =>
                        sum +
                        (h.orcaFulfillmentItemLot?.fulfillmentItemId === item.id
                          ? h.qty
                          : 0),
                      0,
                    ) !== item.qty,
                )
              )
                continue;
              if (selectedLines + holds.length > 500) {
                if (!selected.length)
                  throw pickError(
                    'WAVE_TOO_LARGE',
                    'The first parcel exceeds the 500-line pick-list limit.',
                  );
                break selection;
              }
              selectedLines += holds.length;
              selected.push({ parcel, holds });
              if (selected.length === 50) break selection;
            }
          }
          if (!selected.length)
            throw pickError(
              'NO_ELIGIBLE_LINES',
              'No unassigned, unexpired parcels before this cut-off.',
            );
          const wave = await tx.pickWave.create({
            data: {
              id: randomUUID(),
              warehouseId: context.warehouseId,
              waveCode: `PICK-${input.clientScanId}`,
              cutoffAt: cutoff,
              status: 'ASSIGNED',
              createdByPlatformUserId: context.platformUserId,
              assignedToPlatformUserId: input.assigneeId,
            },
          });
          for (const { parcel, holds } of selected) {
            const assigned = await tx.inventoryReservation.updateMany({
              where: {
                id: { in: holds.map((h) => h.id) },
                status: 'ACTIVE',
                assignedAt: null,
                expiresAt: { gt: now },
              },
              data: {
                status: 'PICK_ASSIGNED',
                assignedAt: now,
                expiresAt: null,
                version: { increment: 1 },
              },
            });
            if (assigned.count !== holds.length)
              throw pickError(
                'STALE_RESERVATION',
                'Reservations changed during assignment.',
              );
            await tx.fulfillmentItemLot.updateMany({
              where: {
                id: {
                  in: holds.flatMap((h) =>
                    h.fulfillmentItemLotId ? [h.fulfillmentItemLotId] : [],
                  ),
                },
                pickWaveId: null,
              },
              data: { pickWaveId: wave.id, version: { increment: 1 } },
            });
            await tx.fulfillmentOrder.update({
              where: { id: parcel.id },
              data: {
                status: 'PICK_ASSIGNED',
                pickAssignedAt: now,
                version: { increment: 1 },
              },
            });
          }
          return { waveId: wave.id, status: wave.status };
        },
      );
    };
    return transaction
      ? run(transaction)
      : this.db.withOrcaContext(context, run);
  }
  async confirm(lineId: string, input: PickScanDto, context: OrcaRlsContext) {
    this.scope(context, 'inventory.update');
    return this.db.withOrcaContext(context, async (tx) => {
      await this.role(tx, context, false, true);
      const line = await this.line(tx, lineId, context);
      return this.operation(
        tx,
        context,
        input.clientScanId,
        'SCAN',
        { lineId, ...input },
        async () => {
          this.assertParentReady(line.parentReady);
          if (line.version !== input.expectedVersion)
            throw pickError(
              'STALE_VERSION',
              'Reload the line before another scan.',
            );
          if (
            await tx.operationalException.count({
              where: {
                aggregateId: line.id,
                reasonCode: 'PICK_SHORT',
                status: 'OPEN',
                warehouseId: context.warehouseId,
              },
            })
          )
            throw pickError(
              'PICK_SHORT',
              'Manager must resolve the short pick first.',
            );
          const reservation =
            line.orcaInventoryReservationFulfillmentItemLotId.find(
              (r) => r.status === 'PICK_ASSIGNED',
            );
          validatePickScan(
            {
              bin: line.orcaBin.code,
              sku: line.orcaProduct.sku,
              lot: line.orcaLot.lotCode,
              remaining: reservation
                ? reservation.qty - reservation.consumedQty
                : 0,
            },
            input,
          );
          if (!reservation)
            throw pickError('NOT_ASSIGNED', 'No unpicked hold is assigned.');
          const approval = await tx.operationalException.findFirst({
            where: {
              tenantId: line.tenantId,
              warehouseId: line.warehouseId,
              reasonCode: 'PICK_SHORT',
              status: 'RESOLVED',
              evidenceRefs: {
                path: ['replacementLineIds'],
                array_contains: [line.id],
              },
            },
            select: { id: true },
          });
          const proof = await tx.pickConfirmation.create({
            data: {
              id: randomUUID(),
              tenantId: line.tenantId,
              warehouseId: line.warehouseId,
              fulfillmentItemLotId: line.id,
              qty: input.qty,
              pickedByPlatformUserId: context.platformUserId,
              pickedAt: new Date(),
              operationKey: input.clientScanId,
              substitutionApprovalRef: approval?.id ?? null,
            },
          });
          await this.inventory.consume(
            {
              tenantId: line.tenantId,
              warehouseId: line.warehouseId,
              reservationId: reservation.id,
              pickConfirmationId: proof.id,
              operationKey: `pick:${input.clientScanId}`,
            },
            context,
            tx,
          );
          await this.complete(
            tx,
            line.orcaFulfillmentItem.fulfillmentOrderId,
            line.tenantId,
            line.pickWaveId,
          );
          return {
            lineId: line.id,
            confirmationId: proof.id,
            pickedQty: line.pickedQty + input.qty,
            remainingQty: reservation.qty - reservation.consumedQty - input.qty,
            version: line.version + 1,
          };
        },
      );
    });
  }
  async short(lineId: string, input: PickShortDto, context: OrcaRlsContext) {
    this.scope(context, 'inventory.update');
    // Object I/O is outside the effect transaction. Live role/assignment and durable
    // replay are checked again below; a completed replay never depends on storage.
    const preflight = await this.db.withOrcaContext(context, async (tx) => {
      await this.role(tx, context, false, true);
      const line = await this.line(tx, lineId, context);
      const prior = await tx.pickOperation.findUnique({
        where: {
          warehouseId_operationKey: {
            warehouseId: context.warehouseId,
            operationKey: input.clientScanId,
          },
        },
      });
      return { tenantId: line.tenantId, replay: !!prior };
    });
    if (!preflight.replay) {
      if (!this.evidenceStorage)
        throw pickError(
          'EVIDENCE_UNAVAILABLE',
          'Upload storage is unavailable.',
        );
      await this.evidenceStorage.verify(
        pickEvidenceObject(input.evidenceKey, {
          tenantId: preflight.tenantId,
          warehouseId: context.warehouseId,
          lineId,
          actorId: context.platformUserId,
        }),
      );
    }
    return this.db.withOrcaContext(context, async (tx) => {
      await this.role(tx, context, false, true);
      const line = await this.line(tx, lineId, context);
      return this.operation(
        tx,
        context,
        input.clientScanId,
        'SHORT',
        { lineId, ...input },
        async () => {
          this.assertParentReady(line.parentReady);
          const remaining =
            line.orcaInventoryReservationFulfillmentItemLotId.reduce(
              (sum, r) => sum + r.qty - r.consumedQty,
              0,
            );
          if (
            line.version !== input.expectedVersion ||
            input.observedQty >= remaining ||
            !input.reason.trim() ||
            !input.evidenceKey.trim()
          )
            throw pickError(
              'INVALID_SHORTAGE',
              'Record evidence and an observed quantity below the remaining hold.',
              'VALIDATION',
            );
          if (
            await tx.operationalException.count({
              where: {
                aggregateId: line.id,
                reasonCode: 'PICK_SHORT',
                status: 'OPEN',
              },
            })
          )
            throw pickError(
              'PICK_SHORT',
              'This line already has an unresolved shortage.',
            );
          const countId = randomUUID(),
            id = randomUUID();
          await tx.operationalException.create({
            data: {
              id,
              tenantId: line.tenantId,
              warehouseId: line.warehouseId,
              aggregateType: 'pick_line',
              aggregateId: line.id,
              reasonCode: 'PICK_SHORT',
              status: 'OPEN',
              correlationId: input.clientScanId,
              evidenceRefs: {
                observedQty: input.observedQty,
                remainingQty: remaining,
                pickedQty: line.pickedQty,
                reason: input.reason,
                evidenceKey: input.evidenceKey,
                spotCountId: countId,
                actorId: context.platformUserId,
              },
            },
          });
          await this.shortInventory.request(id, context, tx);
          await tx.fulfillmentItemLot.update({
            where: { id: line.id },
            data: { version: { increment: 1 } },
          });
          if (line.pickWaveId)
            await tx.pickWave.update({
              where: { id: line.pickWaveId },
              data: { status: 'EXCEPTION', version: { increment: 1 } },
            });
          await tx.outboxEvent.createMany({
            data: [
              {
                id: randomUUID(),
                tenantId: line.tenantId,
                warehouseId: line.warehouseId,
                aggregateType: 'pick_line',
                aggregateId: line.id,
                type: 'pick.short_reported',
                payload: { version: 1, shortageId: id, spotCountId: countId },
              },
            ],
          });
          return {
            shortageId: id,
            status: 'PICK_SHORT',
            spotCountId: countId,
            pickedQty: line.pickedQty,
            version: line.version + 1,
          };
        },
      );
    });
  }
  async replace(
    shortageId: string,
    input: PickReplacementDto,
    context: OrcaRlsContext,
  ) {
    this.scope(context, 'execution.update');
    // UC-84 explicitly authorizes Manager's reservation correction, never physical consumption.
    const inventoryContext = {
      ...context,
      action: 'inventory.update' as const,
    };
    return this.db.withOrcaContext(inventoryContext, async (tx) => {
      await this.role(tx, context, true);
      return this.operation(
        tx,
        inventoryContext,
        input.clientScanId,
        'REPLACE',
        { shortageId, ...input },
        async () => {
          await tx.$queryRaw`SELECT id FROM operational_exceptions WHERE id=${shortageId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
          const shortage = await tx.operationalException.findFirst({
            where: {
              id: shortageId,
              warehouseId: context.warehouseId,
              reasonCode: 'PICK_SHORT',
              status: 'OPEN',
              aggregateType: 'pick_line',
            },
          });
          if (!shortage || !input.reason.trim())
            throw pickError(
              'NOT_FOUND',
              'Open shortage and approval reason are required.',
              'NOT_FOUND',
            );
          const line = await this.line(tx, shortage.aggregateId, context, true);
          this.assertParentReady(line.parentReady);
          const reservation =
            line.orcaInventoryReservationFulfillmentItemLotId.find(
              (r) => r.status === 'PICK_ASSIGNED',
            );
          if (!reservation)
            throw pickError(
              'NO_REPLACEMENT',
              'The source reservation is no longer assigned.',
            );
          const holds = await this.inventory.reserveFefo(
            {
              tenantId: line.tenantId,
              warehouseId: line.warehouseId,
              fulfillmentOrderId: line.orcaFulfillmentItem.fulfillmentOrderId,
              fulfillmentItemId: line.orcaFulfillmentItem.id,
              productId: line.productId,
              qty: reservation.qty - reservation.consumedQty,
              operationKey: `replace:${input.clientScanId}`,
              replacementReservationId: reservation.id,
              substitutionApprovalRef: shortage.id,
            },
            inventoryContext,
            tx,
          );
          await tx.fulfillmentItemLot.updateMany({
            where: { id: { in: holds.map((h) => h.fulfillmentItemLotId) } },
            data: { pickWaveId: line.pickWaveId, version: { increment: 1 } },
          });
          await tx.operationalException.update({
            where: { id: shortage.id },
            data: {
              status: 'RESOLVED',
              resolutionRef: input.clientScanId,
              evidenceRefs: {
                reported: shortage.evidenceRefs,
                approvedBy: context.platformUserId,
                approvedAt: new Date().toISOString(),
                reason: input.reason,
                replacements: holds.map((h) => ({
                  lotId: h.lotId,
                  binId: h.binId,
                  qty: h.qty,
                })),
                replacementLineIds: holds.map((h) => h.fulfillmentItemLotId),
              },
            },
          });
          if (line.pickWaveId)
            await tx.pickWave.update({
              where: { id: line.pickWaveId },
              data: { status: 'IN_PROGRESS', version: { increment: 1 } },
            });
          return {
            shortageId: shortage.id,
            status: 'RESOLVED',
            replacementLineIds: holds.map((h) => h.fulfillmentItemLotId),
          };
        },
      );
    });
  }
  private async line(
    tx: Prisma.TransactionClient,
    id: string,
    context: OrcaPlatformRlsContext & { warehouseId: string },
    manager = false,
  ) {
    // Serialize an entire wave so simultaneous last-line scans cannot leave it incomplete.
    const reference = await tx.fulfillmentItemLot.findFirst({
      where: { id, warehouseId: context.warehouseId },
      select: {
        pickWaveId: true,
        orcaFulfillmentItem: { select: { fulfillmentOrderId: true } },
      },
    });
    // Parent before wave/line: serialize hold/cancel with physical stock effects.
    const parentReady = reference
      ? await this.parentReady(
          tx,
          reference.orcaFulfillmentItem.fulfillmentOrderId,
        )
      : false;
    if (reference?.pickWaveId)
      await tx.$queryRaw`SELECT id FROM pick_waves WHERE id=${reference.pickWaveId}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM fulfillment_item_lots WHERE id=${id}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
    const line = await tx.fulfillmentItemLot.findFirst({
      where: { id, warehouseId: context.warehouseId },
      select: LINE_SELECT,
    });
    if (
      !line ||
      !line.pickWaveId ||
      !line.orcaPickWave ||
      (!manager &&
        line.orcaPickWave.assignedToPlatformUserId !==
          context.platformUserId) ||
      !['PICK_ASSIGNED', 'PICKING', 'PICKED'].includes(
        line.orcaFulfillmentItem.fulfillmentOrder.status,
      )
    )
      throw pickError(
        'NOT_ASSIGNED',
        'Current task assignment is required.',
        'AUTHORIZATION',
      );
    return { ...line, parentReady };
  }
  private async parentReady(tx: Prisma.TransactionClient, parcelId: string) {
    const [row] = await tx.$queryRaw<{ allowed: boolean }[]>`
      SELECT public.orca_pick_parent_ready(${parcelId}::uuid) AS allowed`;
    return row?.allowed === true;
  }
  private assertParentReady(allowed: boolean) {
    if (!allowed)
      throw pickError(
        'ORDER_BLOCKED',
        'The parent order is held or no longer allocated.',
      );
  }
  private async complete(
    tx: Prisma.TransactionClient,
    parcelId: string,
    tenantId: string,
    waveId: string | null,
  ): Promise<void> {
    const remaining = await tx.inventoryReservation.count({
      where: {
        tenantId,
        fulfillmentOrderId: parcelId,
        status: 'PICK_ASSIGNED',
      },
    });
    await tx.fulfillmentOrder.update({
      where: { id: parcelId },
      data: {
        status: remaining ? 'PICKING' : 'PICKED',
        ...(!remaining ? { pickedAt: new Date() } : {}),
        version: { increment: 1 },
      },
    });
    if (!remaining)
      await tx.$executeRaw`SELECT public.orca_pick_billing_intent(${parcelId}::uuid)`;
    if (waveId) {
      const rows = await tx.fulfillmentItemLot.findMany({
        where: { pickWaveId: waveId },
        select: {
          orcaInventoryReservationFulfillmentItemLotId: {
            where: { status: 'PICK_ASSIGNED' },
            select: { id: true },
          },
        },
      });
      await tx.pickWave.update({
        where: { id: waveId },
        data: {
          status: rows.some(
            (r) => r.orcaInventoryReservationFulfillmentItemLotId.length,
          )
            ? 'IN_PROGRESS'
            : 'COMPLETED',
          version: { increment: 1 },
        },
      });
    }
  }
  private async operation(
    tx: Prisma.TransactionClient,
    context: OrcaPlatformRlsContext & { warehouseId: string },
    key: string,
    kind: string,
    payload: unknown,
    work: () => Promise<Prisma.InputJsonObject>,
  ): Promise<Prisma.JsonValue> {
    const hash = createHash('sha256')
      .update(JSON.stringify(payload))
      .digest('hex');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'pick-operation:' + context.warehouseId + ':' + key},0))`;
    const prior = await tx.pickOperation.findUnique({
      where: {
        warehouseId_operationKey: {
          warehouseId: context.warehouseId,
          operationKey: key,
        },
      },
    });
    if (prior) {
      if (
        prior.actorId !== context.platformUserId ||
        prior.kind !== kind ||
        prior.requestHash !== hash
      )
        throw pickError(
          'IDEMPOTENCY_CONFLICT',
          'Scan reference has different content.',
        );
      return prior.result;
    }
    const result = await work();
    const saved = await tx.pickOperation.create({
      data: {
        id: randomUUID(),
        warehouseId: context.warehouseId,
        actorId: context.platformUserId,
        operationKey: key,
        kind,
        requestHash: hash,
        result,
      },
    });
    return saved.result;
  }
  private async role(
    tx: Prisma.TransactionClient,
    context: OrcaPlatformRlsContext & { warehouseId: string },
    manager: boolean,
    staffOnly = false,
  ): Promise<boolean> {
    const [r] = await tx.$queryRaw<
      { manager: boolean; staff: boolean; warehouse: boolean }[]
    >`SELECT CASE WHEN current_setting('app.system_job',true)='pick_wave' THEN public.orca_pick_wave_worker_actor(${context.platformUserId}::uuid,${context.warehouseId}::uuid) ELSE public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) END AS manager, CASE WHEN current_setting('app.system_job',true)='pick_wave' THEN false ELSE public.orca_has_platform_role(ARRAY['WAREHOUSE_STAFF']) END AS staff, CASE WHEN current_setting('app.system_job',true)='pick_wave' THEN public.orca_pick_wave_worker_actor(${context.platformUserId}::uuid,${context.warehouseId}::uuid) ELSE public.orca_warehouse_allowed(${context.warehouseId}::uuid) END AS warehouse`;
    if (
      !r?.warehouse ||
      (manager ? !r.manager : staffOnly ? !r.staff : !r.manager && !r.staff)
    )
      throw pickError(
        'FORBIDDEN',
        'Live warehouse assignment and action role are required.',
        'AUTHORIZATION',
      );
    return r.manager;
  }
  private scope(
    context: OrcaRlsContext,
    action: string,
  ): asserts context is OrcaPlatformRlsContext & { warehouseId: string } {
    if (
      context.actorScope !== 'PLATFORM' ||
      context.tenantId !== undefined ||
      !context.warehouseId ||
      context.action !== action
    )
      throw pickError(
        'FORBIDDEN',
        'Assigned warehouse context is required.',
        'AUTHORIZATION',
      );
  }
}
