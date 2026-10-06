import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import {
  FulfillmentOrderStatus,
  InventoryReservationStatus,
  InventoryTransactionType,
  PrismaClient,
  ShippingFeePayer,
  TenantStatus,
} from '@prisma/client';

import { type OrcaRlsContext, PrismaService } from '@smartchain/db';

import type {
  ReleaseReservationsCommand,
  ReleasedReservation,
} from '../domain/inventory-reservation.types';
import { PrismaInventoryReservationRepository } from './prisma-inventory-reservation.repository';

function requiredTestUrl(name: string): string {
  const value = process.env[name];
  if (!value || !new URL(value).pathname.endsWith('_test')) {
    throw new Error(`${name} must point to a dedicated *_test database`);
  }
  return value;
}

const hasDbEnv = Boolean(
  process.env['INVENTORY_TEST_OWNER_URL'] &&
    process.env['INVENTORY_TEST_APP_URL'],
);

const describeIntegration = hasDbEnv ? describe : describe.skip;

const MINUTE_MS = 60_000;

interface ReservationSpec {
  readonly qty: number;
  readonly status?: InventoryReservationStatus;
  /** Âm = đã quá hạn. Mặc định 30 phút. */
  readonly expiresInMinutes?: number;
}

interface StockLineSpec {
  readonly onHandQty: number;
  readonly reservedQty: number;
  readonly reservations: readonly ReservationSpec[];
}

interface ArrangedLine {
  readonly productId: string;
  readonly sku: string;
  readonly stockId: string;
  readonly reservationIds: readonly string[];
}

interface ArrangedFulfillmentOrder {
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly orderCode: string;
  readonly fulfillmentOrderId: string;
  readonly lines: readonly ArrangedLine[];
}

function lineAt(order: ArrangedFulfillmentOrder, index: number): ArrangedLine {
  const line = order.lines[index];
  if (line === undefined) throw new Error(`Missing arranged line ${index}`);
  return line;
}

function reservationIdAt(line: ArrangedLine, index: number): string {
  const id = line.reservationIds[index];
  if (id === undefined)
    throw new Error(`Missing arranged reservation ${index}`);
  return id;
}

function allReservationIds(order: ArrangedFulfillmentOrder): string[] {
  return order.lines.flatMap((line) => line.reservationIds);
}

function byReservationId(
  a: ReleasedReservation,
  b: ReleasedReservation,
): number {
  return a.reservationId < b.reservationId
    ? -1
    : a.reservationId > b.reservationId
      ? 1
      : 0;
}

describeIntegration(
  'PrismaInventoryReservationRepository with real PostgreSQL',
  () => {
    let ownerDb: PrismaClient;
    let appDb: PrismaService;
    let repository: PrismaInventoryReservationRepository;

    const tenantAId = randomUUID();
    const tenantBId = randomUUID();
    const tenantListId = randomUUID();
    const tenantIds = [tenantAId, tenantBId, tenantListId];
    const actorUserId = randomUUID();

    async function arrange(
      tenantId: string,
      lines: readonly StockLineSpec[],
      now: Date,
    ): Promise<ArrangedFulfillmentOrder> {
      const suffix = randomUUID().slice(0, 8);
      const warehouseId = randomUUID();
      const warehouseCode = `WH-${suffix}`;
      const orderId = randomUUID();
      const orderCode = `DH-${suffix}`;
      const fulfillmentOrderId = randomUUID();
      const testSellerUserId = randomUUID();

      return ownerDb.$transaction(async (tx) => {
        // Set TENANT RLS context for fixture creation (product, order, fulfillment, inventory, reservation)
        // Include warehouse context for warehouse creation
        await tx.$queryRaw`SELECT
          set_config('app.actor_scope', 'TENANT', true),
          set_config('app.seller_user', ${testSellerUserId}, true),
          set_config('app.platform_user', '', true),
          set_config('app.current_tenant', ${tenantId}, true),
          set_config('app.warehouse', ${warehouseId}, true),
          set_config('app.orca_action', 'inventory.create', true)`;

        await tx.warehouse.create({
          data: {
            id: warehouseId,
            tenantId,
            ownershipScope: 'LEGACY_TENANT',
            code: warehouseCode,
            name: `${warehouseCode} Warehouse`,
            address: '1 Test Street',
            provinceCode: '01',
            districtCode: '001',
            wardCode: '00001',
            latitude: 21.0,
            longitude: 105.8,
            dailyCapacity: 100,
          },
        });
        await tx.order.create({
          data: {
            id: orderId,
            tenantId,
            externalOrderCode: orderCode,
            sourceChannel: 'API',
            recipientName: 'Test Recipient',
            recipientPhone: '0900000000',
            recipientAddress: '2 Test Street',
            toProvinceCode: '01',
            toDistrictCode: '001',
            toWardCode: '00001',
            declaredValue: '100000.00',
            codAmount: '0.00',
            totalAmount: '100000.00',
            shippingFeePayer: ShippingFeePayer.SENDER,
            customerShippingFee: '0.00',
          },
        });
        await tx.fulfillmentOrder.create({
          data: {
            id: fulfillmentOrderId,
            tenantId,
            parentOrderId: orderId,
            warehouseId,
            sequenceNo: 1,
            codAmount: '0.00',
            chargeableWeightG: 500,
            status: FulfillmentOrderStatus.STOCK_RESERVED,
          },
        });

        const arrangedLines: ArrangedLine[] = [];
        for (const [index, line] of lines.entries()) {
          const productId = randomUUID();
          const sku = `SKU-${suffix}-${index}`;
          const stockId = randomUUID();
          await tx.product.create({
            data: {
              id: productId,
              tenantId,
              sku,
              name: `Product ${suffix} ${index}`,
              weightG: 500,
              lengthCm: '10.00',
              widthCm: '5.00',
              heightCm: '3.00',
              declaredValue: '100000.00',
            },
          });
          await tx.inventoryStock.create({
            data: {
              id: stockId,
              tenantId,
              warehouseId,
              productId,
              positionKind: 'LEGACY_UNMAPPED',
              onHandQty: line.onHandQty,
              reservedQty: line.reservedQty,
            },
          });
          const reservationIds: string[] = [];
          for (const reservation of line.reservations) {
            const id = randomUUID();
            await tx.inventoryReservation.create({
              data: {
                id,
                tenantId,
                fulfillmentOrderId,
                productId,
                warehouseId,
                qty: reservation.qty,
                status: reservation.status ?? InventoryReservationStatus.ACTIVE,
                expiresAt: new Date(
                  now.getTime() +
                    (reservation.expiresInMinutes ?? 30) * MINUTE_MS,
                ),
              },
            });
            reservationIds.push(id);
          }
          arrangedLines.push({ productId, sku, stockId, reservationIds });
        }

        return {
          warehouseId,
          warehouseCode,
          orderCode,
          fulfillmentOrderId,
          lines: arrangedLines,
        };
      });
    }

    function command(
      tenantId: string,
      fulfillmentOrderId: string,
      now: Date,
    ): ReleaseReservationsCommand {
      return {
        tenantId,
        fulfillmentOrderId,
        actorUserId,
        reason: 'MANUAL',
        now,
      };
    }

    async function stockQuantities(stockId: string) {
      return ownerDb.inventoryStock.findUniqueOrThrow({
        where: { id: stockId },
        select: { onHandQty: true, reservedQty: true, availableQty: true },
      });
    }

    async function reservationStatuses(ids: readonly string[]) {
      const rows = await ownerDb.inventoryReservation.findMany({
        where: { id: { in: [...ids] } },
        select: { id: true, status: true },
      });
      return ids.map((id) => rows.find((row) => row.id === id)?.status);
    }

    async function ledgerRows(reservationIds: readonly string[]) {
      return ownerDb.inventoryTransaction.findMany({
        where: { refId: { in: [...reservationIds] } },
        orderBy: { refId: 'asc' },
      });
    }

    async function outboxEvents(tenantId: string, fulfillmentOrderId: string) {
      return ownerDb.outboxEvent.findMany({
        where: { tenantId, aggregateId: fulfillmentOrderId },
      });
    }

    beforeAll(async () => {
      ownerDb = new PrismaClient({
        datasources: {
          db: { url: requiredTestUrl('INVENTORY_TEST_OWNER_URL') },
        },
      });
      appDb = new PrismaService({
        datasources: { db: { url: requiredTestUrl('INVENTORY_TEST_APP_URL') } },
      });
      repository = new PrismaInventoryReservationRepository(appDb);

      // Create tenants with RLS context bypass for test fixture setup
      await ownerDb.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.actor_scope', 'PLATFORM', true),
          set_config('app.platform_user', 'test-admin', true),
          set_config('app.seller_user', '', true),
          set_config('app.current_tenant', '', true),
          set_config('app.orca_action', 'seller_status.create', true)`;

        await tx.tenant.createMany({
          data: tenantIds.map((id, index) => ({
            id,
            name: `Reservation Tenant ${index}`,
            slug: `reservation-${id}`,
            status: TenantStatus.ACTIVE,
          })),
        });
      });
    });

    afterAll(async () => {
      if (ownerDb) {
        const where = { tenantId: { in: tenantIds } };
        await ownerDb.outboxEvent.deleteMany({ where });
        await ownerDb.inventoryTransaction.deleteMany({ where });
        await ownerDb.inventoryReservation.deleteMany({ where });
        await ownerDb.fulfillmentOrder.deleteMany({ where });
        await ownerDb.order.deleteMany({ where });
        await ownerDb.inventoryStock.deleteMany({ where });
        await ownerDb.product.deleteMany({ where });
        await ownerDb.warehouse.deleteMany({ where });
        await ownerDb.tenant.deleteMany({ where: { id: { in: tenantIds } } });
        await ownerDb.$disconnect();
      }
      if (appDb) {
        await appDb.$disconnect();
      }
    });

    describe('releaseActiveForFulfillmentOrder', () => {
      it('returns reserved stock to available and records one RELEASE ledger row per reservation plus one outbox event', async () => {
        const now = new Date();
        const order = await arrange(
          tenantAId,
          [
            // reserved 4 = 3 của đơn này + 1 của đơn khác (không được đụng).
            { onHandQty: 10, reservedQty: 4, reservations: [{ qty: 3 }] },
            { onHandQty: 6, reservedQty: 2, reservations: [{ qty: 2 }] },
          ],
          now,
        );
        const tee = lineAt(order, 0);
        const mug = lineAt(order, 1);

        const outcome = await repository.releaseActiveForFulfillmentOrder(
          command(tenantAId, order.fulfillmentOrderId, now),
        );

        expect(outcome.status).toBe('RELEASED');
        const released =
          outcome.status === 'RELEASED' ? outcome.releasedReservations : [];
        expect([...released].sort(byReservationId)).toEqual(
          [
            {
              reservationId: reservationIdAt(tee, 0),
              productId: tee.productId,
              warehouseId: order.warehouseId,
              qty: 3,
              onHandQtyAfter: 10,
              reservedQtyAfter: 1,
              availableQtyAfter: 9,
            },
            {
              reservationId: reservationIdAt(mug, 0),
              productId: mug.productId,
              warehouseId: order.warehouseId,
              qty: 2,
              onHandQtyAfter: 6,
              reservedQtyAfter: 0,
              availableQtyAfter: 6,
            },
          ].sort(byReservationId),
        );
        await expect(stockQuantities(tee.stockId)).resolves.toEqual({
          onHandQty: 10,
          reservedQty: 1,
          availableQty: 9,
        });
        await expect(stockQuantities(mug.stockId)).resolves.toEqual({
          onHandQty: 6,
          reservedQty: 0,
          availableQty: 6,
        });
        await expect(
          reservationStatuses(allReservationIds(order)),
        ).resolves.toEqual([
          InventoryReservationStatus.RELEASED,
          InventoryReservationStatus.RELEASED,
        ]);

        const ledger = await ledgerRows(allReservationIds(order));
        expect(ledger).toHaveLength(2);
        expect(ledger).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              tenantId: tenantAId,
              productId: tee.productId,
              warehouseId: order.warehouseId,
              type: InventoryTransactionType.RELEASE,
              onHandDelta: 0,
              reservedDelta: -3,
              onHandAfter: 10,
              reservedAfter: 1,
              refType: 'inventory_reservation',
              refId: reservationIdAt(tee, 0),
            }),
            expect.objectContaining({
              productId: mug.productId,
              type: InventoryTransactionType.RELEASE,
              onHandDelta: 0,
              reservedDelta: -2,
              onHandAfter: 6,
              reservedAfter: 0,
              refType: 'inventory_reservation',
              refId: reservationIdAt(mug, 0),
            }),
          ]),
        );

        const events = await outboxEvents(tenantAId, order.fulfillmentOrderId);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          aggregateType: 'inventory',
          aggregateId: order.fulfillmentOrderId,
          type: 'inventory.reservations_released',
          payload: {
            version: 1,
            tenantId: tenantAId,
            actorUserId,
            fulfillmentOrderId: order.fulfillmentOrderId,
            reason: 'MANUAL',
            timestamp: now.toISOString(),
            reservations: expect.arrayContaining([
              {
                reservationId: reservationIdAt(tee, 0),
                productId: tee.productId,
                warehouseId: order.warehouseId,
                qty: 3,
              },
              {
                reservationId: reservationIdAt(mug, 0),
                productId: mug.productId,
                warehouseId: order.warehouseId,
                qty: 2,
              },
            ]),
          },
        });
      });

      it('returns NOT_ACTIVE and changes nothing when the same fulfillment order is released again', async () => {
        const now = new Date();
        const order = await arrange(
          tenantAId,
          [{ onHandQty: 10, reservedQty: 2, reservations: [{ qty: 2 }] }],
          now,
        );
        const line = lineAt(order, 0);
        await repository.releaseActiveForFulfillmentOrder(
          command(tenantAId, order.fulfillmentOrderId, now),
        );

        await expect(
          repository.releaseActiveForFulfillmentOrder(
            command(tenantAId, order.fulfillmentOrderId, now),
          ),
        ).resolves.toEqual({ status: 'NOT_ACTIVE' });

        await expect(stockQuantities(line.stockId)).resolves.toEqual({
          onHandQty: 10,
          reservedQty: 0,
          availableQty: 10,
        });
        await expect(ledgerRows(line.reservationIds)).resolves.toHaveLength(1);
        await expect(
          outboxEvents(tenantAId, order.fulfillmentOrderId),
        ).resolves.toHaveLength(1);
      });

      it('releases stock exactly once when two releases of the same fulfillment order race', async () => {
        const now = new Date();
        const order = await arrange(
          tenantAId,
          [{ onHandQty: 10, reservedQty: 3, reservations: [{ qty: 3 }] }],
          now,
        );
        const line = lineAt(order, 0);

        const outcomes = await Promise.all([
          repository.releaseActiveForFulfillmentOrder(
            command(tenantAId, order.fulfillmentOrderId, now),
          ),
          repository.releaseActiveForFulfillmentOrder(
            command(tenantAId, order.fulfillmentOrderId, now),
          ),
        ]);

        expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([
          'NOT_ACTIVE',
          'RELEASED',
        ]);
        await expect(stockQuantities(line.stockId)).resolves.toEqual({
          onHandQty: 10,
          reservedQty: 0,
          availableQty: 10,
        });
        await expect(ledgerRows(line.reservationIds)).resolves.toHaveLength(1);
        await expect(
          outboxEvents(tenantAId, order.fulfillmentOrderId),
        ).resolves.toHaveLength(1);
      });

      it('releases only active unexpired reservations and leaves expired, consumed, expired-status and released ones untouched', async () => {
        const now = new Date();
        const order = await arrange(
          tenantAId,
          [
            {
              onHandQty: 20,
              reservedQty: 3,
              reservations: [
                { qty: 1 },
                { qty: 2, expiresInMinutes: -1 },
                { qty: 3, status: InventoryReservationStatus.CONSUMED },
                { qty: 4, status: InventoryReservationStatus.EXPIRED },
                { qty: 5, status: InventoryReservationStatus.RELEASED },
              ],
            },
          ],
          now,
        );
        const line = lineAt(order, 0);

        const outcome = await repository.releaseActiveForFulfillmentOrder(
          command(tenantAId, order.fulfillmentOrderId, now),
        );

        expect(outcome).toMatchObject({
          status: 'RELEASED',
          releasedReservations: [
            {
              reservationId: reservationIdAt(line, 0),
              qty: 1,
              reservedQtyAfter: 2,
            },
          ],
        });
        await expect(reservationStatuses(line.reservationIds)).resolves.toEqual(
          [
            InventoryReservationStatus.RELEASED,
            InventoryReservationStatus.ACTIVE,
            InventoryReservationStatus.CONSUMED,
            InventoryReservationStatus.EXPIRED,
            InventoryReservationStatus.RELEASED,
          ],
        );
        await expect(stockQuantities(line.stockId)).resolves.toEqual({
          onHandQty: 20,
          reservedQty: 2,
          availableQty: 18,
        });
      });

      it('returns NOT_ACTIVE and writes nothing when no reservation of the fulfillment order is still active', async () => {
        const now = new Date();
        const order = await arrange(
          tenantAId,
          [
            {
              onHandQty: 10,
              reservedQty: 2,
              reservations: [
                { qty: 2, expiresInMinutes: -5 },
                { qty: 1, status: InventoryReservationStatus.CONSUMED },
              ],
            },
          ],
          now,
        );
        const line = lineAt(order, 0);

        await expect(
          repository.releaseActiveForFulfillmentOrder(
            command(tenantAId, order.fulfillmentOrderId, now),
          ),
        ).resolves.toEqual({ status: 'NOT_ACTIVE' });

        await expect(stockQuantities(line.stockId)).resolves.toEqual({
          onHandQty: 10,
          reservedQty: 2,
          availableQty: 8,
        });
        await expect(ledgerRows(line.reservationIds)).resolves.toEqual([]);
        await expect(
          outboxEvents(tenantAId, order.fulfillmentOrderId),
        ).resolves.toEqual([]);
      });

      it("leaves other fulfillment orders' reservations untouched", async () => {
        const now = new Date();
        const released = await arrange(
          tenantAId,
          [{ onHandQty: 5, reservedQty: 1, reservations: [{ qty: 1 }] }],
          now,
        );
        const untouched = await arrange(
          tenantAId,
          [{ onHandQty: 7, reservedQty: 2, reservations: [{ qty: 2 }] }],
          now,
        );

        await repository.releaseActiveForFulfillmentOrder(
          command(tenantAId, released.fulfillmentOrderId, now),
        );

        await expect(
          reservationStatuses(allReservationIds(untouched)),
        ).resolves.toEqual([InventoryReservationStatus.ACTIVE]);
        await expect(
          stockQuantities(lineAt(untouched, 0).stockId),
        ).resolves.toEqual({ onHandQty: 7, reservedQty: 2, availableQty: 5 });
      });

      it('returns NOT_FOUND for an unknown fulfillment order or one owned by another tenant', async () => {
        const now = new Date();
        const order = await arrange(
          tenantAId,
          [{ onHandQty: 5, reservedQty: 1, reservations: [{ qty: 1 }] }],
          now,
        );

        await expect(
          repository.releaseActiveForFulfillmentOrder(
            command(tenantBId, order.fulfillmentOrderId, now),
          ),
        ).resolves.toEqual({ status: 'NOT_FOUND' });
        await expect(
          repository.releaseActiveForFulfillmentOrder(
            command(tenantAId, randomUUID(), now),
          ),
        ).resolves.toEqual({ status: 'NOT_FOUND' });

        await expect(
          reservationStatuses(allReservationIds(order)),
        ).resolves.toEqual([InventoryReservationStatus.ACTIVE]);
        await expect(
          stockQuantities(lineAt(order, 0).stockId),
        ).resolves.toEqual({ onHandQty: 5, reservedQty: 1, availableQty: 4 });
      });

      it('rolls back every change when reserved stock no longer covers a reservation', async () => {
        const now = new Date();
        const order = await arrange(
          tenantAId,
          [
            { onHandQty: 10, reservedQty: 2, reservations: [{ qty: 2 }] },
            // Dữ liệu lệch: reservation 1 nhưng dòng tồn không còn giữ gì.
            { onHandQty: 5, reservedQty: 0, reservations: [{ qty: 1 }] },
          ],
          now,
        );

        await expect(
          repository.releaseActiveForFulfillmentOrder(
            command(tenantAId, order.fulfillmentOrderId, now),
          ),
        ).rejects.toMatchObject({
          code: 'INVENTORY.RESERVATION_STOCK_MISMATCH',
        });

        await expect(
          reservationStatuses(allReservationIds(order)),
        ).resolves.toEqual([
          InventoryReservationStatus.ACTIVE,
          InventoryReservationStatus.ACTIVE,
        ]);
        await expect(
          stockQuantities(lineAt(order, 0).stockId),
        ).resolves.toEqual({ onHandQty: 10, reservedQty: 2, availableQty: 8 });
        await expect(
          stockQuantities(lineAt(order, 1).stockId),
        ).resolves.toEqual({ onHandQty: 5, reservedQty: 0, availableQty: 5 });
        await expect(ledgerRows(allReservationIds(order))).resolves.toEqual([]);
        await expect(
          outboxEvents(tenantAId, order.fulfillmentOrderId),
        ).resolves.toEqual([]);
      });

      it('rolls back when the stock row of a reservation is missing', async () => {
        const now = new Date();
        const order = await arrange(
          tenantAId,
          [{ onHandQty: 5, reservedQty: 1, reservations: [{ qty: 1 }] }],
          now,
        );
        await ownerDb.inventoryStock.delete({
          where: { id: lineAt(order, 0).stockId },
        });

        await expect(
          repository.releaseActiveForFulfillmentOrder(
            command(tenantAId, order.fulfillmentOrderId, now),
          ),
        ).rejects.toMatchObject({
          code: 'INVENTORY.RESERVATION_STOCK_MISMATCH',
        });

        await expect(
          reservationStatuses(allReservationIds(order)),
        ).resolves.toEqual([InventoryReservationStatus.ACTIVE]);
      });
    });

    describe('list and summarize', () => {
      const listNow = new Date();
      let soon: ArrangedFulfillmentOrder;
      let middle: ArrangedFulfillmentOrder;
      let later: ArrangedFulfillmentOrder;
      let expectedOrder: string[];

      beforeAll(async () => {
        soon = await arrange(
          tenantListId,
          [
            {
              onHandQty: 5,
              reservedQty: 1,
              reservations: [{ qty: 1, expiresInMinutes: 3 }],
            },
          ],
          listNow,
        );
        middle = await arrange(
          tenantListId,
          [
            {
              onHandQty: 5,
              reservedQty: 2,
              reservations: [{ qty: 2, expiresInMinutes: 8 }],
            },
          ],
          listNow,
        );
        later = await arrange(
          tenantListId,
          [
            {
              onHandQty: 5,
              reservedQty: 1,
              reservations: [{ qty: 1, expiresInMinutes: 25 }],
            },
            {
              onHandQty: 5,
              reservedQty: 1,
              reservations: [{ qty: 1, expiresInMinutes: 26 }],
            },
          ],
          listNow,
        );
        await arrange(
          tenantListId,
          [
            {
              onHandQty: 5,
              reservedQty: 1,
              reservations: [
                { qty: 1, expiresInMinutes: -1 },
                { qty: 1, status: InventoryReservationStatus.CONSUMED },
              ],
            },
          ],
          listNow,
        );
        await arrange(
          tenantBId,
          [{ onHandQty: 5, reservedQty: 1, reservations: [{ qty: 1 }] }],
          listNow,
        );
        expectedOrder = [
          reservationIdAt(lineAt(soon, 0), 0),
          reservationIdAt(lineAt(middle, 0), 0),
          reservationIdAt(lineAt(later, 0), 0),
          reservationIdAt(lineAt(later, 1), 0),
        ];
      });

      const rlsCtx: OrcaRlsContext = {
        actorScope: 'TENANT',
        sellerUserId: randomUUID(),
        tenantId: tenantListId,
        action: 'inventory.read',
      };

      it('returns only active unexpired reservations of the tenant, soonest to expire first', async () => {
        const page = await repository.list(
          tenantListId,
          { limit: 20 },
          listNow,
          rlsCtx,
        );

        expect(page.items.map((item) => item.id)).toEqual(expectedOrder);
        expect(page.pagination).toEqual({
          limit: 20,
          hasNext: false,
          nextCursor: null,
        });
      });

      it('maps order, product and warehouse fields and the remaining TTL at the given time', async () => {
        const page = await repository.list(
          tenantListId,
          { limit: 20, fulfillmentOrderId: soon.fulfillmentOrderId },
          listNow,
          rlsCtx,
        );

        expect(page.items).toEqual([
          {
            id: reservationIdAt(lineAt(soon, 0), 0),
            fulfillmentOrderId: soon.fulfillmentOrderId,
            parentOrderCode: soon.orderCode,
            fulfillmentSequenceNo: 1,
            productId: lineAt(soon, 0).productId,
            sku: lineAt(soon, 0).sku,
            productName: expect.any(String),
            warehouseId: soon.warehouseId,
            warehouseCode: soon.warehouseCode,
            warehouseName: `${soon.warehouseCode} Warehouse`,
            qty: 1,
            createdAt: expect.any(Date),
            expiresAt: new Date(listNow.getTime() + 3 * MINUTE_MS),
            ttlRemainingSeconds: 180,
          },
        ]);
      });

      it('filters by fulfillment order', async () => {
        const page = await repository.list(
          tenantListId,
          { limit: 20, fulfillmentOrderId: later.fulfillmentOrderId },
          listNow,
          rlsCtx,
        );

        expect(page.items.map((item) => item.id)).toEqual(
          expectedOrder.slice(2),
        );
      });

      it('walks every page with the cursor without duplicates or gaps', async () => {
        const seen: string[] = [];
        let cursor: string | undefined;
        for (let pageIndex = 0; pageIndex < 4; pageIndex += 1) {
          const page = await repository.list(
            tenantListId,
            { limit: 1, cursor },
            listNow,
            rlsCtx,
          );
          seen.push(...page.items.map((item) => item.id));
          expect(page.pagination.hasNext).toBe(pageIndex < 3);
          cursor = page.pagination.nextCursor ?? undefined;
        }

        expect(seen).toEqual(expectedOrder);
      });

      it('counts active reservations that are still unexpired at the given time', async () => {
        await expect(
          repository.summarize(tenantListId, listNow, rlsCtx),
        ).resolves.toEqual({ activeReservations: 4 });
        await expect(
          repository.summarize(
            tenantListId,
            new Date(listNow.getTime() + 10 * MINUTE_MS),
            rlsCtx,
          ),
        ).resolves.toEqual({ activeReservations: 2 });
      });
    });
  },
);
