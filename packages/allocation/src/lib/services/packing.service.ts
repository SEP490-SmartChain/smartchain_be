import { createHash, randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma, type DeploymentEnvironment } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import {
  ApplicationError,
  EvidenceStorage,
  RealtimeEventBusPort,
  UploadRateLimiter,
} from '@orca/shared';

import { verifyPackedContents } from '../domain/packed-contents';
import {
  handoverEvidenceObject,
  newHandoverEvidence,
  manifestCode,
} from '../domain/handover-evidence';
import type {
  CreateManifestDto,
  PackParcelDto,
  SignManifestDto,
  RemoveManifestShipmentDto,
} from '../dto/packing.dto';
import type {
  PackingDispatchHold,
  PackingQueueView,
} from '../dto/packing-view.dto';

function failure(
  code: string,
  message: string,
  category:
    | 'CONFLICT'
    | 'AUTHORIZATION'
    | 'NOT_FOUND'
    | 'BUSINESS_RULE' = 'CONFLICT',
): ApplicationError {
  return new ApplicationError({
    category,
    code: `PACK.${code}`,
    message,
    messageKey:
      category === 'AUTHORIZATION' ? 'common.forbidden' : 'common.conflict',
  });
}
interface ParentView {
  id: string;
  status: string;
  ready: boolean;
  code: string;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
}
interface PackingDispatchHoldRow {
  fulfillmentOrderId: string;
  dispatchHold: PackingDispatchHold | null;
}
interface HandoverDisplayRow {
  shipmentId: string;
  carrierName: string;
  accountEnvironment: DeploymentEnvironment | null;
  orderCode: string;
  sequenceNo: number;
}

@Injectable()
export class PackingService {
  constructor(
    private readonly db: PrismaService,
    @Optional() private readonly evidenceStorage?: EvidenceStorage,
    @Optional() private readonly evidenceLimiter?: UploadRateLimiter,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  private async evidenceScope(
    context: OrcaDatabaseContext,
    id: string,
    read = false,
    sellerId?: string,
  ) {
    return this.db.withOrcaActor(context, async (tx) => {
      await this.authorize(tx, context);
      if (
        context.actorScope !== 'PLATFORM' ||
        !context.warehouseId ||
        context.action !== (read ? 'handover.read' : 'handover.update')
      )
        throw failure(
          'FORBIDDEN',
          'Assigned warehouse handover authority required.',
          'AUTHORIZATION',
        );
      const manifest = await tx.manifest.findFirst({
        where: { id, warehouseId: context.warehouseId },
        select: { status: true, evidenceKey: true },
      });
      if (!manifest)
        throw failure('NOT_FOUND', 'Manifest not found.', 'NOT_FOUND');
      if (!read && manifest.status !== 'DRAFT')
        throw failure(
          'MANIFEST_CHANGED',
          'Only a draft can receive handover evidence.',
        );
      const members = await tx.manifestShipment.findMany({
        where: { manifestId: id, warehouseId: context.warehouseId },
        select: { shipmentId: true, tenantId: true },
        orderBy: { shipmentId: 'asc' },
      });
      if (
        !read &&
        sellerId &&
        (!members.length || members.some((m) => m.tenantId !== sellerId))
      )
        throw failure(
          'MIXED_SELLER_MANIFEST',
          'This manifest contains parcels from other sellers and cannot be signed from a single-seller view.',
        );
      const membershipHash = createHash('sha256')
        .update(members.map((m) => m.shipmentId).join(','))
        .digest('hex');
      return {
        warehouseId: context.warehouseId,
        manifestId: id,
        actorId: context.platformUserId,
        membershipHash,
        manifest,
      };
    });
  }
  async presignEvidence(
    context: OrcaDatabaseContext,
    id: string,
    input: { contentType: string; fileSizeBytes: number; sha256: string },
    sellerId?: string,
  ) {
    const scope = await this.evidenceScope(context, id, false, sellerId);
    if (!this.evidenceStorage || !this.evidenceLimiter)
      throw failure('EVIDENCE_UNAVAILABLE', 'Evidence storage is unavailable.');
    const object = newHandoverEvidence(scope, input);
    if (
      !(await this.evidenceLimiter.consume(scope.warehouseId, scope.actorId))
        .isAllowed
    )
      throw failure(
        'EVIDENCE_RATE_LIMITED',
        'Wait before uploading another image.',
      );
    const upload = await this.evidenceStorage.signUpload(object);
    await this.evidenceScope(context, id, false, sellerId);
    return { evidenceKey: object.objectKey, upload };
  }
  async confirmEvidence(
    context: OrcaDatabaseContext,
    id: string,
    key: string,
    sellerId?: string,
  ) {
    const scope = await this.evidenceScope(context, id, false, sellerId);
    if (!this.evidenceStorage)
      throw failure('EVIDENCE_UNAVAILABLE', 'Evidence storage is unavailable.');
    await this.evidenceStorage.verify(handoverEvidenceObject(key, scope));
    await this.evidenceScope(context, id, false, sellerId);
    return { evidenceKey: key, verified: true };
  }
  async downloadEvidence(context: OrcaDatabaseContext, id: string) {
    const scope = await this.evidenceScope(context, id, true);
    const key = scope.manifest.evidenceKey;
    if (!key || scope.manifest.status !== 'SIGNED')
      throw failure(
        'INVALID_EVIDENCE',
        'No signed handover photograph is attached.',
      );
    handoverEvidenceObject(key, scope, false);
    if (!this.evidenceStorage)
      throw failure('EVIDENCE_UNAVAILABLE', 'Evidence storage is unavailable.');
    const download = await this.evidenceStorage.signDownload(key);
    await this.evidenceScope(context, id, true);
    return download;
  }

  async list(
    context: OrcaDatabaseContext,
    cursor?: string,
    includeDisplay = false,
    sellerId?: string,
  ): Promise<PackingQueueView> {
    return this.db.withOrcaActor(context, async (tx) => {
      await this.authorize(tx, context);
      const rows = await tx.fulfillmentOrder.findMany({
        where: {
          warehouseId: context.warehouseId,
          ...(sellerId ? { tenantId: sellerId } : {}),
          status: {
            in: [
              'PICKED',
              'PACKED',
              'PACKED_AWAITING_LABEL',
              'LABEL_VERIFYING',
              'LABEL_CREATED',
              'DISPATCH_FAILED',
            ],
          },
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        select: { id: true, status: true, version: true, sequenceNo: true },
        orderBy: { id: 'asc' },
        take: 51,
      });
      const visible = rows.slice(0, 50);
      const holds = includeDisplay
        ? await this.dispatchHolds(
            tx,
            visible.map((row) => row.id),
          )
        : null;
      const items: PackingQueueView['items'] = [];
      for (const row of visible) {
        const parent = await this.parent(tx, row.id, false);
        items.push({
          id: row.id,
          status: row.status,
          version: row.version,
          sequenceNo: row.sequenceNo,
          orderCode: parent.code,
          ...(holds ? { dispatchHold: holds.get(row.id) ?? null } : {}),
        });
      }
      return {
        items,
        nextCursor: rows.length > 50 ? (rows[49]?.id ?? null) : null,
      };
    });
  }

  async detail(
    context: OrcaDatabaseContext,
    id: string,
    includeDisplay = false,
    sellerId?: string,
  ) {
    return this.db.withOrcaActor(context, async (tx) => {
      await this.authorize(tx, context);
      const parent = await this.parent(tx, id, false);
      const parcel = await tx.fulfillmentOrder.findFirst({
        where: {
          id,
          warehouseId: context.warehouseId,
          ...(sellerId ? { tenantId: sellerId } : {}),
        },
        select: {
          id: true,
          status: true,
          version: true,
          sequenceNo: true,
          items: {
            select: {
              id: true,
              qty: true,
              productId: true,
              orcaFulfillmentItemLotFulfillmentItemId: {
                select: { pickedQty: true },
              },
            },
          },
          orcaPackingRecordFulfillmentOrderId: {
            select: {
              id: true,
              actualWeightG: true,
              actualLengthCm: true,
              actualWidthCm: true,
              actualHeightCm: true,
            },
          },
          shipments: {
            where: { active: true, direction: 'OUTBOUND' },
            select: {
              id: true,
              trackingNumber: true,
              bookingState: true,
              carrierAccountId: true,
            },
          },
        },
      });
      if (!parcel) throw failure('NOT_FOUND', 'Parcel not found.', 'NOT_FOUND');
      const products = await tx.product.findMany({
        where: { id: { in: parcel.items.map((i) => i.productId) } },
        select: { id: true, sku: true, name: true },
      });
      const holds = includeDisplay
        ? await this.dispatchHolds(tx, [parcel.id])
        : null;
      return {
        id: parcel.id,
        status: parcel.status,
        version: parcel.version,
        sequenceNo: parcel.sequenceNo,
        orderCode: parent.code,
        ...(holds ? { dispatchHold: holds.get(parcel.id) ?? null } : {}),
        recipientName: parent.recipientName,
        recipientPhone: parent.recipientPhone,
        recipientAddress: parent.recipientAddress,
        items: parcel.items.map((i) => ({
          id: i.id,
          qty: i.qty,
          pickedQty: i.orcaFulfillmentItemLotFulfillmentItemId.reduce(
            (n, l) => n + l.pickedQty,
            0,
          ),
          sku: products.find((p) => p.id === i.productId)?.sku ?? null,
          name: products.find((p) => p.id === i.productId)?.name ?? null,
        })),
        packing: parcel.orcaPackingRecordFulfillmentOrderId.map((p) => ({
          ...p,
          actualLengthCm: p.actualLengthCm.toString(),
          actualWidthCm: p.actualWidthCm.toString(),
          actualHeightCm: p.actualHeightCm.toString(),
        })),
        shipments: parcel.shipments,
      };
    });
  }

  async pack(
    context: OrcaDatabaseContext,
    id: string,
    input: PackParcelDto,
  ): Promise<Prisma.JsonValue> {
    return this.db
      .withOrcaActor(context, async (tx) => {
        await this.authorize(tx, context);
        return this.operation(
          tx,
          context,
          input.operationId,
          'PACK',
          { id, ...input },
          async () => {
            const parent = await this.parent(tx, id, true);
            if (!parent.ready)
              throw failure(
                'ORDER_BLOCKED',
                'The parent order is cancelled, held or awaiting cancellation.',
              );
            await tx.$queryRaw`SELECT id FROM fulfillment_orders WHERE id=${id}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
            const parcel = await tx.fulfillmentOrder.findFirst({
              where: { id, warehouseId: context.warehouseId },
              select: {
                id: true,
                tenantId: true,
                status: true,
                version: true,
                items: {
                  select: {
                    id: true,
                    qty: true,
                    orcaFulfillmentItemLotFulfillmentItemId: {
                      select: { pickedQty: true },
                    },
                  },
                },
              },
            });
            if (
              !parcel ||
              parcel.status !== 'PICKED' ||
              parcel.version !== input.expectedVersion
            )
              throw failure(
                'STALE_VERSION',
                'Reload the picked parcel before packing.',
              );
            verifyPackedContents(
              parcel.items.map((i) => ({
                id: i.id,
                qty: i.qty,
                pickedQty: i.orcaFulfillmentItemLotFulfillmentItemId.reduce(
                  (n, l) => n + l.pickedQty,
                  0,
                ),
              })),
              input.contents,
            );
            const packageId = randomUUID(),
              now = new Date();
            if (context.actorScope !== 'PLATFORM' || !context.warehouseId)
              throw failure(
                'FORBIDDEN',
                'Warehouse actor required.',
                'AUTHORIZATION',
              );
            await tx.packingRecord.create({
              data: {
                id: packageId,
                tenantId: parcel.tenantId,
                fulfillmentOrderId: id,
                warehouseId: context.warehouseId,
                packedByPlatformUserId: context.platformUserId,
                contentVerifiedAt: now,
                packedAt: now,
                actualWeightG: input.actualWeightG,
                actualLengthCm: input.actualLengthCm,
                actualWidthCm: input.actualWidthCm,
                actualHeightCm: input.actualHeightCm,
              },
            });
            if (input.materials.length)
              await tx.packingMaterialUsage.createMany({
                data: input.materials.map((m) => ({
                  id: randomUUID(),
                  tenantId: parcel.tenantId,
                  packingRecordId: packageId,
                  warehouseId: context.warehouseId ?? '',
                  materialCode: m.materialCode,
                  qty: m.qty,
                  unit: m.unit,
                  operationKey: `${input.operationId}:${m.materialCode}`,
                })),
              });
            await tx.fulfillmentOrder.update({
              where: { id },
              data: {
                status: 'PACKED',
                packedAt: now,
                version: { increment: 1 },
              },
            });
            await tx.outboxEvent.createMany({
              data: [
                {
                  id: randomUUID(),
                  tenantId: parcel.tenantId,
                  warehouseId: context.warehouseId,
                  aggregateType: 'package',
                  aggregateId: packageId,
                  type: 'package.packed',
                  payload: {
                    version: 1,
                    packageId,
                    tenantId: parcel.tenantId,
                    fulfillmentOrderId: id,
                    contents: input.contents.map((i) => ({ ...i })),
                    materials: input.materials.map((m) => ({ ...m })),
                  },
                },
              ],
            });
            await tx.$executeRaw`SELECT public.orca_pack_billing_intent(${packageId}::uuid)`;
            return { id: packageId, status: 'PACKED' };
          },
        );
      })
      .then((res) => {
        void this.realtime
          ?.publishWakeup('dispatch_relay')
          .catch(() => undefined);
        return res;
      });
  }

  async handoverOptions(
    context: OrcaDatabaseContext,
    shipmentCursor?: string,
    manifestCursor?: string,
    includeDisplay = false,
    sellerId?: string,
  ) {
    return this.db.withOrcaActor(context, async (tx) => {
      await this.authorize(tx, context);
      const shipments = await tx.shipment.findMany({
        where: {
          warehouseId: context.warehouseId,
          ...(sellerId ? { tenantId: sellerId } : {}),
          active: true,
          bookingState: 'CONFIRMED',
          direction: 'OUTBOUND',
          fulfillmentOrder: { status: 'LABEL_CREATED' },
          // Carrier already picked up: not handover-able; tracking raises an exception instead.
          status: 'LABEL_CREATED',
          orcaManifestShipmentShipmentId: { none: {} },
          ...(shipmentCursor ? { id: { gt: shipmentCursor } } : {}),
        },
        select: {
          id: true,
          trackingNumber: true,
          carrierAccountId: true,
          fulfillmentOrderId: true,
        },
        orderBy: { id: 'asc' },
        take: 101,
      });
      const manifests = await tx.manifest.findMany({
        where: {
          warehouseId: context.warehouseId,
          parcelCount: { gt: 0 },
          ...(sellerId
            ? {
                orcaManifestShipmentManifestId: {
                  some: { tenantId: sellerId },
                },
              }
            : {}),
          ...(manifestCursor ? { id: { gt: manifestCursor } } : {}),
        },
        select: {
          id: true,
          manifestCode: true,
          status: true,
          parcelCount: true,
          carrierAccountId: true,
          carrierAckRef: true,
          carrierSignerName: true,
          signedAt: true,
          evidenceKey: true,
          orcaManifestShipmentManifestId: {
            select: {
              tenantId: true,
              orcaShipment: {
                select: {
                  id: true,
                  trackingNumber: true,
                  status: true,
                  pickedUpAt: true,
                },
              },
            },
          },
        },
        orderBy: { id: 'asc' },
        take: 101,
      });
      const readyShipments = shipments.slice(0, 100);
      const display =
        includeDisplay && readyShipments.length
          ? await tx.$queryRaw<
              HandoverDisplayRow[]
            >`SELECT * FROM public.orca_handover_display(${readyShipments.map((row) => row.id)}::uuid[])`
          : [];
      const displayByShipment = new Map(
        display.map((row) => [row.shipmentId, row]),
      );
      return {
        shipments: includeDisplay
          ? readyShipments.map((row) => {
              const labels = displayByShipment.get(row.id);
              return {
                ...row,
                carrierName: labels?.carrierName ?? null,
                accountEnvironment: labels?.accountEnvironment ?? null,
                orderCode: labels?.orderCode ?? null,
                sequenceNo: labels?.sequenceNo ?? null,
              };
            })
          : readyShipments,
        manifests: manifests
          .slice(0, 100)
          .map(({ orcaManifestShipmentManifestId, evidenceKey, ...m }) => ({
            ...m,
            hasHandoverPhoto: !!evidenceKey?.startsWith(
              `warehouses/${context.warehouseId}/manifests/${m.id}/`,
            ),
            ...(sellerId
              ? {
                  hasOtherSellerParcels: orcaManifestShipmentManifestId.some(
                    (s) => s.tenantId !== sellerId,
                  ),
                }
              : {}),
            shipments: (sellerId
              ? orcaManifestShipmentManifestId.filter(
                  (s) => s.tenantId === sellerId,
                )
              : orcaManifestShipmentManifestId
            ).map((s) => s.orcaShipment),
          })),
        nextShipmentCursor:
          shipments.length > 100 ? (shipments[99]?.id ?? null) : null,
        nextManifestCursor:
          manifests.length > 100 ? (manifests[99]?.id ?? null) : null,
      };
    });
  }

  async manifest(
    context: OrcaDatabaseContext,
    input: CreateManifestDto,
    sellerId?: string,
  ): Promise<Prisma.JsonValue> {
    return this.db.withOrcaActor(context, async (tx) => {
      await this.authorize(tx, context);
      return this.operation(
        tx,
        context,
        input.operationId,
        'MANIFEST',
        input,
        async () => {
          const shipments = await tx.shipment.findMany({
            where: {
              id: { in: input.shipmentIds },
              warehouseId: context.warehouseId,
              status: 'LABEL_CREATED',
            },
            select: {
              id: true,
              tenantId: true,
              fulfillmentOrderId: true,
              carrierAccountId: true,
              trackingNumber: true,
              bookingState: true,
              active: true,
              direction: true,
            },
          });
          if (
            shipments.length !== input.shipmentIds.length ||
            !shipments[0]?.carrierAccountId ||
            new Set(shipments.map((s) => s.carrierAccountId)).size !== 1
          )
            throw failure(
              'MANIFEST_MISMATCH',
              'Select confirmed parcels from one warehouse and carrier account.',
            );
          if (sellerId && shipments.some((s) => s.tenantId !== sellerId))
            throw failure(
              'SELLER_SCOPE_MISMATCH',
              'All parcels in a seller-scoped manifest must belong to the selected seller.',
            );
          // Lock parent orders in UUID order before parcel/shipment/manifest locks.
          const parcels = await tx.fulfillmentOrder.findMany({
            where: { id: { in: shipments.map((s) => s.fulfillmentOrderId) } },
            select: { id: true, parentOrderId: true },
            orderBy: { parentOrderId: 'asc' },
          });
          for (const parcel of parcels)
            if (!(await this.parent(tx, parcel.id, true)).ready)
              throw failure(
                'ORDER_BLOCKED',
                'An order is held or being cancelled.',
              );
          for (const s of [...shipments].sort((a, b) =>
            a.id.localeCompare(b.id),
          )) {
            await tx.$queryRaw`SELECT id FROM fulfillment_orders WHERE id=${s.fulfillmentOrderId}::uuid FOR UPDATE`;
            await tx.$queryRaw`SELECT id FROM shipments WHERE id=${s.id}::uuid FOR UPDATE`;
            const live = await tx.shipment.findFirst({
              where: {
                id: s.id,
                warehouseId: context.warehouseId,
                active: true,
                bookingState: 'CONFIRMED',
                direction: 'OUTBOUND',
                fulfillmentOrder: { status: 'LABEL_CREATED' },
                orcaManifestShipmentShipmentId: { none: {} },
              },
              select: { id: true },
            });
            if (!live || !s.trackingNumber)
              throw failure(
                'LABEL_REQUIRED',
                'Every manifest parcel needs a confirmed, active waybill.',
              );
          }
          if (!context.warehouseId)
            throw failure('FORBIDDEN', 'Warehouse required.', 'AUTHORIZATION');
          const id = randomUUID();
          await tx.manifest.create({
            data: {
              id,
              warehouseId: context.warehouseId,
              carrierAccountId: shipments[0].carrierAccountId,
              manifestCode: manifestCode(new Date()),
              status: 'DRAFT',
              parcelCount: shipments.length,
            },
          });
          await tx.manifestShipment.createMany({
            data: shipments.map((s) => ({
              manifestId: id,
              shipmentId: s.id,
              tenantId: s.tenantId,
              warehouseId: context.warehouseId ?? '',
            })),
          });
          return { id, status: 'DRAFT' };
        },
      );
    });
  }

  async sign(
    context: OrcaDatabaseContext,
    id: string,
    input: SignManifestDto,
    sellerId?: string,
  ): Promise<Prisma.JsonValue> {
    // Network I/O precedes row locks. Existing exact retries remain readable even if storage is down.
    const prior = await this.handoverReplay(context, id, input);
    if (prior !== undefined) return prior;
    try {
      await this.confirmEvidence(context, id, input.evidenceKey, sellerId);
    } catch (error: unknown) {
      // Another exact request may have committed while the photo was being verified.
      const committed = await this.handoverReplay(context, id, input);
      if (committed !== undefined) return committed;
      throw error;
    }
    return this.db
      .withOrcaActor(context, async (tx) => {
        await this.authorize(tx, context);
        return this.operation(
          tx,
          context,
          input.operationId,
          'HANDOVER',
          { id, ...input },
          async () => {
            const membership = await tx.manifestShipment.findMany({
              where: { manifestId: id, warehouseId: context.warehouseId },
              select: {
                shipmentId: true,
                tenantId: true,
                orcaShipment: {
                  select: {
                    fulfillmentOrderId: true,
                    fulfillmentOrder: { select: { parentOrderId: true } },
                  },
                },
              },
            });
            if (!membership.length)
              throw failure('NOT_FOUND', 'Manifest not found.', 'NOT_FOUND');
            if (sellerId && membership.some((m) => m.tenantId !== sellerId))
              throw failure(
                'MIXED_SELLER_MANIFEST',
                'This manifest contains parcels from other sellers and cannot be signed from a single-seller view.',
              );
            for (const m of [...membership].sort((a, b) =>
              a.orcaShipment.fulfillmentOrder.parentOrderId.localeCompare(
                b.orcaShipment.fulfillmentOrder.parentOrderId,
              ),
            ))
              if (
                !(
                  await this.parent(tx, m.orcaShipment.fulfillmentOrderId, true)
                ).ready
              )
                throw failure(
                  'ORDER_BLOCKED',
                  'An order is cancelled or awaiting cancellation.',
                );
            for (const m of [...membership].sort((a, b) =>
              a.shipmentId.localeCompare(b.shipmentId),
            )) {
              await tx.$queryRaw`SELECT id FROM fulfillment_orders WHERE id=${m.orcaShipment.fulfillmentOrderId}::uuid FOR UPDATE`;
              await tx.$queryRaw`SELECT id FROM shipments WHERE id=${m.shipmentId}::uuid FOR UPDATE`;
            }
            await tx.$queryRaw`SELECT id FROM manifests WHERE id=${id}::uuid AND warehouse_id=${context.warehouseId}::uuid FOR UPDATE`;
            const manifest = await tx.manifest.findFirst({
              where: { id, warehouseId: context.warehouseId },
              select: {
                status: true,
                parcelCount: true,
                carrierAccountId: true,
              },
            });
            const liveMembership = await tx.manifestShipment.findMany({
              where: { manifestId: id, warehouseId: context.warehouseId },
              select: { shipmentId: true, tenantId: true },
            });
            if (sellerId && liveMembership.some((m) => m.tenantId !== sellerId))
              throw failure(
                'MIXED_SELLER_MANIFEST',
                'This manifest contains parcels from other sellers and cannot be signed from a single-seller view.',
              );
            if (
              !manifest ||
              manifest.status !== 'DRAFT' ||
              manifest.parcelCount !== membership.length ||
              liveMembership.length !== membership.length ||
              liveMembership.some(
                (m) =>
                  !membership.some((old) => old.shipmentId === m.shipmentId),
              )
            )
              throw failure(
                'MANIFEST_CHANGED',
                'Manifest membership changed. Reload before signing.',
              );
            if (input.confirmedParcelCount !== manifest.parcelCount)
              throw failure(
                'PARCEL_COUNT_MISMATCH',
                'The physical parcel count must match every parcel on the current manifest.',
                'BUSINESS_RULE',
              );
            if (context.actorScope !== 'PLATFORM' || !context.warehouseId)
              throw failure(
                'FORBIDDEN',
                'Warehouse authority required.',
                'AUTHORIZATION',
              );
            handoverEvidenceObject(input.evidenceKey, {
              warehouseId: context.warehouseId,
              manifestId: id,
              actorId: context.platformUserId,
              membershipHash: createHash('sha256')
                .update(
                  liveMembership
                    .map((m) => m.shipmentId)
                    .sort()
                    .join(','),
                )
                .digest('hex'),
            });
            const now = new Date();
            for (const m of membership) {
              const shipment = await tx.shipment.findFirst({
                where: {
                  id: m.shipmentId,
                  warehouseId: context.warehouseId,
                  active: true,
                  bookingState: 'CONFIRMED',
                  carrierAccountId: manifest.carrierAccountId,
                  fulfillmentOrder: { status: 'LABEL_CREATED' },
                },
                select: { trackingNumber: true },
              });
              if (!shipment?.trackingNumber)
                throw failure(
                  'LABEL_REQUIRED',
                  'A manifest parcel is no longer eligible.',
                );
              await tx.fulfillmentOrder.update({
                where: { id: m.orcaShipment.fulfillmentOrderId },
                data: {
                  status: 'HANDED_OVER',
                  handedOverAt: now,
                  version: { increment: 1 },
                },
              });
              await tx.manifestShipment.update({
                where: {
                  manifestId_shipmentId: {
                    manifestId: id,
                    shipmentId: m.shipmentId,
                  },
                },
                data: { confirmedAt: now },
              });
              await tx.outboxEvent.createMany({
                data: [
                  {
                    id: randomUUID(),
                    tenantId: m.tenantId,
                    warehouseId: context.warehouseId,
                    aggregateType: 'fulfillment_order',
                    aggregateId: m.orcaShipment.fulfillmentOrderId,
                    type: 'parcel.handed_over',
                    payload: {
                      version: 1,
                      manifestId: id,
                      shipmentId: m.shipmentId,
                      tenantId: m.tenantId,
                      orderId: m.orcaShipment.fulfillmentOrder.parentOrderId,
                      carrierSignerName: input.carrierSignerName,
                      carrierAckRef: input.carrierAckRef ?? null,
                      evidenceKey: input.evidenceKey,
                      confirmationSource: 'WAREHOUSE_PHYSICAL_HANDOVER',
                      confirmedParcelCount: input.confirmedParcelCount,
                      actorId:
                        context.actorScope === 'PLATFORM'
                          ? context.platformUserId
                          : '',
                    },
                  },
                ],
              });
            }
            if (context.actorScope !== 'PLATFORM')
              throw failure(
                'FORBIDDEN',
                'Warehouse Staff required.',
                'AUTHORIZATION',
              );
            await tx.manifest.update({
              where: { id },
              data: {
                status: 'SIGNED',
                signedAt: now,
                signedByPlatformUserId: context.platformUserId,
                carrierAckRef: input.carrierAckRef ?? null,
                carrierSignerName: input.carrierSignerName,
                evidenceKey: input.evidenceKey,
              },
            });
            return { id, status: 'SIGNED' };
          },
        );
      })
      .then((res) => {
        void this.realtime
          ?.publishWakeup('outbox_realtime')
          .catch(() => undefined);
        return res;
      });
  }

  async removeDraftShipment(
    context: OrcaDatabaseContext,
    id: string,
    input: RemoveManifestShipmentDto,
    sellerId?: string,
  ): Promise<Prisma.JsonValue> {
    return this.db.withOrcaActor(context, async (tx) => {
      await this.authorize(tx, context);
      if (context.action !== 'handover.create')
        throw failure(
          'FORBIDDEN',
          'Draft editing authority required.',
          'AUTHORIZATION',
        );
      return this.operation(
        tx,
        context,
        input.operationId,
        'MANIFEST',
        { id, ...input },
        async () => {
          const member = await tx.manifestShipment.findFirst({
            where: {
              manifestId: id,
              shipmentId: input.shipmentId,
              warehouseId: context.warehouseId,
            },
            select: {
              tenantId: true,
              orcaShipment: { select: { fulfillmentOrderId: true } },
            },
          });
          if (!member)
            throw failure('NOT_FOUND', 'Draft parcel not found.', 'NOT_FOUND');
          if (sellerId && member.tenantId !== sellerId)
            throw failure(
              'SELLER_SCOPE_MISMATCH',
              'Only parcels belonging to the selected seller can be removed in this view.',
            );
          await this.parent(tx, member.orcaShipment.fulfillmentOrderId, true);
          await tx.$queryRaw`SELECT id FROM fulfillment_orders WHERE id=${member.orcaShipment.fulfillmentOrderId}::uuid FOR UPDATE`;
          await tx.$queryRaw`SELECT id FROM shipments WHERE id=${input.shipmentId}::uuid FOR UPDATE`;
          const [result] = await tx.$queryRaw<
            { removed: boolean }[]
          >`SELECT public.orca_remove_draft_manifest_shipment(${context.warehouseId}::uuid,${id}::uuid,${input.shipmentId}::uuid) AS removed`;
          if (!result?.removed)
            throw failure(
              'MANIFEST_CHANGED',
              'Only an unchanged draft can have parcels removed.',
            );
          return { id, status: 'DRAFT' };
        },
      );
    });
  }

  private async dispatchHolds(
    tx: Prisma.TransactionClient,
    parcelIds: string[],
  ): Promise<Map<string, PackingDispatchHold | null>> {
    if (!parcelIds.length) return new Map();
    const rows = await tx.$queryRaw<
      PackingDispatchHoldRow[]
    >`SELECT * FROM public.orca_packing_dispatch_holds(${parcelIds}::uuid[])`;
    return new Map(
      rows.map((row) => [row.fulfillmentOrderId, row.dispatchHold ?? null]),
    );
  }

  private async parent(
    tx: Prisma.TransactionClient,
    id: string,
    lock: boolean,
  ): Promise<ParentView> {
    const [row] = await tx.$queryRaw<
      ParentView[]
    >`SELECT * FROM public.orca_fulfillment_parent(${id}::uuid,${lock})`;
    if (!row) throw failure('NOT_FOUND', 'Parcel not found.', 'NOT_FOUND');
    return row;
  }
  private async authorize(
    tx: Prisma.TransactionClient,
    context: OrcaDatabaseContext,
  ): Promise<void> {
    if (context.actorScope !== 'PLATFORM' || !context.warehouseId)
      throw failure(
        'FORBIDDEN',
        'Live assigned warehouse authority required.',
        'AUTHORIZATION',
      );
    const [row] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT public.orca_pack_actor(${context.warehouseId}::uuid) AS allowed`;
    if (!row?.allowed)
      throw failure(
        'FORBIDDEN',
        'Live warehouse action grant required.',
        'AUTHORIZATION',
      );
  }
  private async handoverReplay(
    context: OrcaDatabaseContext,
    id: string,
    input: SignManifestDto,
  ): Promise<Prisma.JsonValue | undefined> {
    return this.db.withOrcaActor(context, async (tx) => {
      await this.authorize(tx, context);
      if (
        context.actorScope !== 'PLATFORM' ||
        context.action !== 'handover.update'
      )
        throw failure(
          'FORBIDDEN',
          'Physical handover authority required.',
          'AUTHORIZATION',
        );
      const [prior] = await tx.$queryRaw<
        {
          actor_id: string;
          kind: string;
          request_hash: string;
          result: Prisma.JsonValue;
        }[]
      >`SELECT actor_id,kind,request_hash,result FROM fulfillment_operations WHERE warehouse_id=${context.warehouseId}::uuid AND operation_key=${input.operationId}::uuid`;
      if (!prior) return undefined;
      const hash = createHash('sha256')
        .update(JSON.stringify({ id, ...input }))
        .digest('hex');
      if (
        prior.actor_id !== context.platformUserId ||
        prior.kind !== 'HANDOVER' ||
        prior.request_hash !== hash
      )
        throw failure(
          'IDEMPOTENCY_CONFLICT',
          'Operation reference has different content.',
        );
      return prior.result;
    });
  }

  private async operation(
    tx: Prisma.TransactionClient,
    context: OrcaDatabaseContext,
    key: string,
    kind: string,
    payload: unknown,
    work: () => Promise<Prisma.InputJsonObject>,
  ): Promise<Prisma.JsonValue> {
    const hash = createHash('sha256')
      .update(JSON.stringify(payload))
      .digest('hex');
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'fulfillment:' + context.warehouseId + ':' + key},0))`;
    const [prior] = await tx.$queryRaw<
      {
        actor_id: string;
        kind: string;
        request_hash: string;
        result: Prisma.JsonValue;
      }[]
    >`SELECT actor_id,kind,request_hash,result FROM fulfillment_operations WHERE warehouse_id=${context.warehouseId}::uuid AND operation_key=${key}::uuid`;
    if (prior) {
      if (
        context.actorScope !== 'PLATFORM' ||
        prior.actor_id !== context.platformUserId ||
        prior.kind !== kind ||
        prior.request_hash !== hash
      )
        throw failure(
          'IDEMPOTENCY_CONFLICT',
          'Operation reference has different content.',
        );
      return prior.result;
    }
    const result = await work();
    if (context.actorScope !== 'PLATFORM')
      throw failure('FORBIDDEN', 'Warehouse actor required.', 'AUTHORIZATION');
    await tx.$executeRaw`INSERT INTO fulfillment_operations(warehouse_id,operation_key,actor_id,kind,request_hash,result) VALUES(${context.warehouseId}::uuid,${key}::uuid,${context.platformUserId}::uuid,${kind},${hash},${JSON.stringify(result)}::jsonb)`;
    return result as Prisma.JsonObject;
  }
}
