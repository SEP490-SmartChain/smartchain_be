import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@prisma/client';
import type {
  BinLocation,
  FulfillmentItemLot,
  FulfillmentOrder,
  FulfillmentOrderItem,
  InventoryReservation,
  InventoryStock,
  Order,
  OrderItem,
  Product,
  ProductLot,
  Shipment,
  Warehouse,
  WarehouseZone,
} from '@prisma/client';

import { type PrismaService, type OrcaRlsContext } from '@orca/db';

import { InventoryClock } from '../adapters/inventory-clock';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { LotRecallService } from './lot-recall.service';
import { LotTraceService } from './lot-trace.service';
import { PrismaInventoryFacade } from './prisma-inventory-facade';

const enabled =
  process.env['ORCA_DISPOSABLE_DB'] === '1' &&
  !!process.env['BILLING_TEST_APP_URL'];

/** Cursor pages hold at most 50 rows; a 51-row corpus proves the boundary. */
const PAGE_SIZE = 50;
const CORPUS_SIZE = PAGE_SIZE + 1;

type PlatformContext = Extract<OrcaRlsContext, { actorScope: 'PLATFORM' }>;
type TenantContext = Extract<OrcaRlsContext, { actorScope: 'TENANT' }>;
type PlatformActor = 'staff' | 'manager' | 'ops';

interface WarehouseFixture {
  warehouse: Warehouse;
  zone: WarehouseZone;
  bin: BinLocation;
}

interface RecallFixture {
  product: Product;
  lot: ProductLot;
  bin: BinLocation;
  stock: InventoryStock;
  parent: Order;
  orderItem: OrderItem;
  parcel: FulfillmentOrder;
  item: FulfillmentOrderItem;
  source: FulfillmentItemLot;
  shipment: Shipment | null;
}

interface AlternativeStock {
  lot: ProductLot;
  stock: InventoryStock;
  bin: BinLocation;
}

interface DeliveredParcel {
  orderId: string;
  orderItemId: string;
  parcelId: string;
  itemId: string;
  fulfillmentItemLotId: string;
  shipmentId: string;
}

interface DeliveredCorpus {
  product: Product;
  lot: ProductLot;
  stock: InventoryStock;
  bin: BinLocation;
  parcels: DeliveredParcel[];
}

function jsonField(value: unknown, key: string): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return undefined;
  return Object.entries(value).find(([name]) => name === key)?.[1];
}

function jsonKeys(value: unknown): string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return [];
  return Object.entries(value)
    .map(([name]) => name)
    .sort();
}

function stringArrayField(value: unknown, key: string): string[] {
  const candidate = jsonField(value, key);
  if (!Array.isArray(candidate))
    throw new Error(`Expected a ${key} array in the JSON payload.`);
  const result: string[] = [];
  for (const entry of candidate) {
    if (typeof entry !== 'string')
      throw new Error(`Expected string entries in ${key}.`);
    result.push(entry);
  }
  return result;
}

(enabled ? describe : describe.skip)(
  'P3 recall and trace workflows on restricted PostgreSQL',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      principals: IntegrationPrincipals,
      recall: LotRecallService,
      trace: LotTraceService,
      picker: PrismaInventoryFacade;
    let tenantId: string,
      sellerId: string,
      staffId: string,
      managerId: string,
      opsId: string,
      carrierId: string,
      carrierServiceId: string,
      carrierAccountId: string;
    let primary: WarehouseFixture;
    const clock = new InventoryClock();

    function platform(
      action: OrcaRlsContext['action'],
      who: PlatformActor = 'staff',
      warehouseId: string = primary.warehouse.id,
    ): PlatformContext {
      return {
        actorScope: 'PLATFORM',
        platformUserId:
          who === 'staff' ? staffId : who === 'manager' ? managerId : opsId,
        warehouseId,
        action,
      };
    }

    function seller(action: OrcaRlsContext['action']): TenantContext {
      return {
        actorScope: 'TENANT',
        sellerUserId: sellerId,
        tenantId,
        warehouseId: primary.warehouse.id,
        action,
      };
    }

    function recallCommand(
      overrides: Partial<{
        operationId: string;
        expectedVersion: number;
        reason: string;
      }> = {},
    ) {
      return {
        operationId: randomUUID(),
        expectedVersion: 1,
        reason: 'Synthetic P3 recall reason',
        ...overrides,
      };
    }

    async function createZone(
      warehouse: Warehouse,
      zoneType: 'STORAGE' | 'QUARANTINE' = 'STORAGE',
    ): Promise<WarehouseZone> {
      return owner.warehouseZone.create({
        data: {
          id: randomUUID(),
          warehouseId: warehouse.id,
          code: randomUUID(),
          zoneType,
          isActive: true,
        },
      });
    }

    async function createBin(
      warehouse: Warehouse,
      zone?: WarehouseZone,
    ): Promise<BinLocation> {
      const targetZone = zone ?? (await createZone(warehouse));
      return owner.binLocation.create({
        data: {
          id: randomUUID(),
          warehouseId: warehouse.id,
          zoneId: targetZone.id,
          code: randomUUID(),
          barcode: randomUUID(),
          maxWeightG: 100000000n,
          maxVolumeM3: '100',
          isActive: true,
        },
      });
    }

    async function createWarehouseFixture(): Promise<WarehouseFixture> {
      const warehouse = await owner.warehouse.create({
        data: {
          id: randomUUID(),
          code: randomUUID(),
          name: 'Synthetic P3 recall warehouse',
          address: 'Synthetic warehouse address',
          provinceCode: '01',
          wardCode: '00001',
          latitude: 21,
          longitude: 105,
          dailyCapacity: 1000,
          operatingStartMinute: 0,
          operatingEndMinute: 1440,
        },
      });
      const zone = await createZone(warehouse);
      const bin = await createBin(warehouse, zone);
      return { warehouse, zone, bin };
    }

    async function createProduct(trackExpiry = false): Promise<Product> {
      return owner.product.create({
        data: {
          id: randomUUID(),
          tenantId,
          sku: randomUUID(),
          name: 'Synthetic recall SKU',
          weightG: 100,
          lengthCm: 10,
          widthCm: 10,
          heightCm: 10,
          declaredValue: '1000',
          trackExpiry,
        },
      });
    }

    async function createLot(
      productId: string,
      firstReceivedAt: Date = new Date(),
    ): Promise<ProductLot> {
      return owner.productLot.create({
        data: {
          id: randomUUID(),
          tenantId,
          productId,
          lotCode: randomUUID(),
          status: 'SELLABLE',
          firstReceivedAt,
        },
      });
    }

    async function createStock(
      warehouse: Warehouse,
      productId: string,
      lotId: string,
      binId: string,
      onHandQty: number,
    ): Promise<InventoryStock> {
      return owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId: warehouse.id,
          productId,
          lotId,
          binId,
          stockState: 'SELLABLE',
          onHandQty,
          unitWeightG: 100,
          unitVolumeM3: '0.001',
        },
      });
    }

    async function fixture(picked = 0): Promise<RecallFixture> {
      const product = await createProduct();
      const lot = await createLot(product.id);
      const bin = await createBin(primary.warehouse, primary.zone);
      const stock = await createStock(
        primary.warehouse,
        product.id,
        lot.id,
        bin.id,
        10 - picked,
      );
      const parent = await owner.order.create({
        data: {
          id: randomUUID(),
          tenantId,
          externalOrderCode: randomUUID(),
          sourceChannel: 'SYNTHETIC',
          recipientName: 'Synthetic recall person',
          recipientPhone: '0000000123',
          recipientAddress: 'Synthetic private address',
          toProvinceCode: '01',
          toWardCode: '00001',
          declaredValue: 0,
          codAmount: 0,
          totalAmount: 0,
          shippingFeePayer: 'SENDER',
          customerShippingFee: 0,
          status: picked > 0 ? 'DELIVERED' : 'ALLOCATED',
        },
      });
      const orderItem = await owner.orderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          orderId: parent.id,
          productId: product.id,
          qty: 4,
          unitPrice: 0,
        },
      });
      const parcel = await owner.fulfillmentOrder.create({
        data: {
          id: randomUUID(),
          tenantId,
          parentOrderId: parent.id,
          warehouseId: primary.warehouse.id,
          sequenceNo: 1,
          codAmount: 0,
          chargeableWeightG: 400,
          status: picked > 0 ? 'PACKED' : 'STOCK_RESERVED',
        },
      });
      const item = await owner.fulfillmentOrderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          fulfillmentOrderId: parcel.id,
          productId: product.id,
          qty: 4,
          warehouseId: primary.warehouse.id,
          parentOrderItemId: orderItem.id,
        },
      });
      const source = await owner.fulfillmentItemLot.create({
        data: {
          id: randomUUID(),
          tenantId,
          fulfillmentItemId: item.id,
          stockId: stock.id,
          lotId: lot.id,
          binId: bin.id,
          warehouseId: primary.warehouse.id,
          productId: product.id,
          allocatedQty: 4,
          pickedQty: picked,
          returnedQty: 0,
        },
      });
      let shipment: Shipment | null = null;
      if (picked > 0) {
        const proof = await owner.pickConfirmation.create({
          data: {
            id: randomUUID(),
            tenantId,
            warehouseId: primary.warehouse.id,
            fulfillmentItemLotId: source.id,
            qty: picked,
            pickedByPlatformUserId: staffId,
            pickedAt: new Date(),
            operationKey: randomUUID(),
          },
        });
        await owner.inventoryTransaction.create({
          data: {
            id: randomUUID(),
            tenantId,
            warehouseId: primary.warehouse.id,
            productId: product.id,
            stockId: stock.id,
            lotId: lot.id,
            binId: bin.id,
            type: 'PICK',
            onHandDelta: -picked,
            reservedDelta: -picked,
            onHandAfter: 10 - picked,
            reservedAfter: 0,
            refType: 'pick_confirmation',
            refId: proof.id,
            operationKey: randomUUID(),
            actorScope: 'PLATFORM',
            actorPlatformUserId: staffId,
          },
        });
        await owner.packingRecord.create({
          data: {
            id: randomUUID(),
            tenantId,
            warehouseId: primary.warehouse.id,
            fulfillmentOrderId: parcel.id,
            contentVerifiedAt: new Date(),
            actualWeightG: 400,
            actualLengthCm: 10,
            actualWidthCm: 10,
            actualHeightCm: 10,
            packedByPlatformUserId: staffId,
            packedAt: new Date(),
          },
        });
        shipment = await owner.shipment.create({
          data: {
            id: randomUUID(),
            tenantId,
            fulfillmentOrderId: parcel.id,
            warehouseId: primary.warehouse.id,
            carrierId,
            serviceId: carrierServiceId,
            carrierAccountId,
            trackingNumber: randomUUID(),
            chargeableWeightG: 400,
            shippingFee: 0,
            status: 'P3_DELIVERED',
            deliveredAt: new Date(Date.now() - 86400000),
            bookingState: 'COMPLETED',
            active: false,
          },
        });
      }
      return {
        product,
        lot,
        bin,
        stock,
        parent,
        orderItem,
        parcel,
        item,
        source,
        shipment,
      };
    }

    async function createHold(
      fixtureInput: RecallFixture,
      qty: number,
      status: 'ACTIVE' | 'PICK_ASSIGNED' = 'ACTIVE',
      reservationId: string = randomUUID(),
    ): Promise<InventoryReservation> {
      await owner.inventoryStock.update({
        where: { id: fixtureInput.stock.id },
        data: { reservedQty: { increment: qty } },
      });
      return owner.inventoryReservation.create({
        data: {
          id: reservationId,
          tenantId,
          warehouseId: primary.warehouse.id,
          productId: fixtureInput.product.id,
          fulfillmentOrderId: fixtureInput.parcel.id,
          stockId: fixtureInput.stock.id,
          fulfillmentItemLotId: fixtureInput.source.id,
          qty,
          status,
          assignedAt: status === 'PICK_ASSIGNED' ? new Date() : null,
          expiresAt:
            status === 'ACTIVE' ? new Date(Date.now() + 1800000) : null,
          operationKey: randomUUID(),
        },
      });
    }

    async function alternative(
      fixtureInput: RecallFixture,
      options: {
        warehouse?: Warehouse;
        zone?: WarehouseZone;
        bin?: BinLocation;
        firstReceivedAt?: Date;
        onHandQty?: number;
      } = {},
    ): Promise<AlternativeStock> {
      const warehouse = options.warehouse ?? primary.warehouse;
      const bin = options.bin ?? (await createBin(warehouse, options.zone));
      const lot = await createLot(
        fixtureInput.product.id,
        options.firstReceivedAt ?? new Date(),
      );
      const stock = await createStock(
        warehouse,
        fixtureInput.product.id,
        lot.id,
        bin.id,
        options.onHandQty ?? 10,
      );
      return { lot, stock, bin };
    }

    async function deliveredCorpus(
      count: number = CORPUS_SIZE,
    ): Promise<DeliveredCorpus> {
      const product = await createProduct();
      const lot = await createLot(product.id);
      const bin = await createBin(primary.warehouse, primary.zone);
      const stock = await createStock(
        primary.warehouse,
        product.id,
        lot.id,
        bin.id,
        count,
      );
      const parcels: DeliveredParcel[] = Array.from({ length: count }, () => ({
        orderId: randomUUID(),
        orderItemId: randomUUID(),
        parcelId: randomUUID(),
        itemId: randomUUID(),
        fulfillmentItemLotId: randomUUID(),
        shipmentId: randomUUID(),
      }));
      const recipientName = 'Cursor Synthetic Name';
      const recipientPhone = '0999888777';
      const deliveredAt = new Date(Date.now() - 86400000);
      await owner.order.createMany({
        data: parcels.map((parcel) => ({
          id: parcel.orderId,
          tenantId,
          externalOrderCode: randomUUID(),
          sourceChannel: 'SYNTHETIC',
          recipientName,
          recipientPhone,
          recipientAddress: 'Synthetic cursor address',
          toProvinceCode: '01',
          toWardCode: '00001',
          declaredValue: 0,
          codAmount: 0,
          totalAmount: 0,
          shippingFeePayer: 'SENDER' as const,
          customerShippingFee: 0,
          status: 'DELIVERED' as const,
        })),
      });
      await owner.orderItem.createMany({
        data: parcels.map((parcel) => ({
          id: parcel.orderItemId,
          tenantId,
          orderId: parcel.orderId,
          productId: product.id,
          qty: 1,
          unitPrice: 0,
        })),
      });
      await owner.fulfillmentOrder.createMany({
        data: parcels.map((parcel) => ({
          id: parcel.parcelId,
          tenantId,
          parentOrderId: parcel.orderId,
          warehouseId: primary.warehouse.id,
          sequenceNo: 1,
          codAmount: 0,
          chargeableWeightG: 100,
          status: 'PACKED' as const,
        })),
      });
      await owner.fulfillmentOrderItem.createMany({
        data: parcels.map((parcel) => ({
          id: parcel.itemId,
          tenantId,
          fulfillmentOrderId: parcel.parcelId,
          productId: product.id,
          qty: 1,
          warehouseId: primary.warehouse.id,
          parentOrderItemId: parcel.orderItemId,
        })),
      });
      await owner.fulfillmentItemLot.createMany({
        data: parcels.map((parcel) => ({
          id: parcel.fulfillmentItemLotId,
          tenantId,
          fulfillmentItemId: parcel.itemId,
          stockId: stock.id,
          lotId: lot.id,
          binId: bin.id,
          warehouseId: primary.warehouse.id,
          productId: product.id,
          allocatedQty: 1,
          pickedQty: 1,
          returnedQty: 0,
        })),
      });
      const snapshotAt = new Date(Date.now() - 90000000);
      await owner.packingRecord.createMany({
        data: parcels.map((parcel) => ({
          id: randomUUID(),
          tenantId,
          warehouseId: primary.warehouse.id,
          fulfillmentOrderId: parcel.parcelId,
          contentVerifiedAt: snapshotAt,
          actualWeightG: 100,
          actualLengthCm: 10,
          actualWidthCm: 10,
          actualHeightCm: 10,
          packedByPlatformUserId: staffId,
          packedAt: snapshotAt,
        })),
      });
      await owner.shipment.createMany({
        data: parcels.map((parcel) => ({
          id: parcel.shipmentId,
          tenantId,
          fulfillmentOrderId: parcel.parcelId,
          warehouseId: primary.warehouse.id,
          carrierId,
          serviceId: carrierServiceId,
          carrierAccountId,
          trackingNumber: randomUUID(),
          chargeableWeightG: 100,
          shippingFee: 0,
          status: 'P3_DELIVERED',
          deliveredAt,
          bookingState: 'COMPLETED' as const,
          active: false,
        })),
      });
      return { product, lot, stock, bin, parcels };
    }

    async function parcelTraceCorpus(count: number = CORPUS_SIZE): Promise<{
      parcelId: string;
      fulfillmentItemLotIds: string[];
    }> {
      const parent = await owner.order.create({
        data: {
          id: randomUUID(),
          tenantId,
          externalOrderCode: randomUUID(),
          sourceChannel: 'SYNTHETIC',
          recipientName: 'Synthetic parcel trace person',
          recipientPhone: '0000000123',
          recipientAddress: 'Synthetic parcel trace address',
          toProvinceCode: '01',
          toWardCode: '00001',
          declaredValue: 0,
          codAmount: 0,
          totalAmount: 0,
          shippingFeePayer: 'SENDER',
          customerShippingFee: 0,
          status: 'DELIVERED',
        },
      });
      const parcel = await owner.fulfillmentOrder.create({
        data: {
          id: randomUUID(),
          tenantId,
          parentOrderId: parent.id,
          warehouseId: primary.warehouse.id,
          sequenceNo: 1,
          codAmount: 0,
          chargeableWeightG: 100,
          status: 'PACKED',
        },
      });
      const rows = Array.from({ length: count }, () => ({
        productId: randomUUID(),
        lotId: randomUUID(),
        stockId: randomUUID(),
        orderItemId: randomUUID(),
        itemId: randomUUID(),
        fulfillmentItemLotId: randomUUID(),
      }));
      const receivedAt = new Date();
      await owner.product.createMany({
        data: rows.map((row) => ({
          id: row.productId,
          tenantId,
          sku: randomUUID(),
          name: 'Synthetic parcel trace SKU',
          weightG: 100,
          lengthCm: 10,
          widthCm: 10,
          heightCm: 10,
          declaredValue: '1000',
          trackExpiry: false,
        })),
      });
      await owner.productLot.createMany({
        data: rows.map((row) => ({
          id: row.lotId,
          tenantId,
          productId: row.productId,
          lotCode: randomUUID(),
          status: 'SELLABLE' as const,
          firstReceivedAt: receivedAt,
        })),
      });
      await owner.inventoryStock.createMany({
        data: rows.map((row) => ({
          id: row.stockId,
          tenantId,
          warehouseId: primary.warehouse.id,
          productId: row.productId,
          lotId: row.lotId,
          binId: primary.bin.id,
          stockState: 'SELLABLE' as const,
          onHandQty: 1,
          unitWeightG: 100,
          unitVolumeM3: '0.001',
        })),
      });
      await owner.orderItem.createMany({
        data: rows.map((row) => ({
          id: row.orderItemId,
          tenantId,
          orderId: parent.id,
          productId: row.productId,
          qty: 1,
          unitPrice: 0,
        })),
      });
      await owner.fulfillmentOrderItem.createMany({
        data: rows.map((row) => ({
          id: row.itemId,
          tenantId,
          fulfillmentOrderId: parcel.id,
          productId: row.productId,
          qty: 1,
          warehouseId: primary.warehouse.id,
          parentOrderItemId: row.orderItemId,
        })),
      });
      await owner.fulfillmentItemLot.createMany({
        data: rows.map((row) => ({
          id: row.fulfillmentItemLotId,
          tenantId,
          fulfillmentItemId: row.itemId,
          stockId: row.stockId,
          lotId: row.lotId,
          binId: primary.bin.id,
          warehouseId: primary.warehouse.id,
          productId: row.productId,
          allocatedQty: 1,
          pickedQty: 0,
          returnedQty: 0,
        })),
      });
      return {
        parcelId: parcel.id,
        fulfillmentItemLotIds: rows.map((row) => row.fulfillmentItemLotId),
      };
    }

    async function reservableParcel(
      fixtureInput: RecallFixture,
      qty = 4,
    ): Promise<{ parcel: FulfillmentOrder; item: FulfillmentOrderItem }> {
      const parent = await owner.order.create({
        data: {
          id: randomUUID(),
          tenantId,
          externalOrderCode: randomUUID(),
          sourceChannel: 'SYNTHETIC',
          recipientName: 'Synthetic reserve person',
          recipientPhone: '0000000123',
          recipientAddress: 'Synthetic reserve address',
          toProvinceCode: '01',
          toWardCode: '00001',
          declaredValue: 0,
          codAmount: 0,
          totalAmount: 0,
          shippingFeePayer: 'SENDER',
          customerShippingFee: 0,
          status: 'ALLOCATED',
        },
      });
      const orderItem = await owner.orderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          orderId: parent.id,
          productId: fixtureInput.product.id,
          qty,
          unitPrice: 0,
        },
      });
      const parcel = await owner.fulfillmentOrder.create({
        data: {
          id: randomUUID(),
          tenantId,
          parentOrderId: parent.id,
          warehouseId: primary.warehouse.id,
          sequenceNo: 1,
          codAmount: 0,
          chargeableWeightG: 100,
          status: 'CREATED',
        },
      });
      const item = await owner.fulfillmentOrderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          fulfillmentOrderId: parcel.id,
          productId: fixtureInput.product.id,
          qty,
          warehouseId: primary.warehouse.id,
          parentOrderItemId: orderItem.id,
        },
      });
      return { parcel, item };
    }

    beforeAll(async () => {
      for (const key of [
        'BILLING_TEST_OWNER_URL',
        'BILLING_TEST_APP_URL',
        'BILLING_TEST_WORKER_URL',
      ]) {
        const url = new URL(process.env[key] ?? '');
        if (url.hostname !== '127.0.0.1' || !url.pathname.endsWith('_test'))
          throw new Error('Disposable DB required');
      }
      owner = new PrismaClient({
        datasources: { db: { url: process.env['BILLING_TEST_OWNER_URL'] } },
      });
      app = createInventoryIntegrationPrisma({
        datasources: { db: { url: process.env['BILLING_TEST_APP_URL'] } },
      });
      principals = new IntegrationPrincipals(owner);
      tenantId = (
        await owner.tenant.create({
          data: {
            id: randomUUID(),
            name: 'Synthetic P3 recall seller',
            slug: randomUUID(),
          },
        })
      ).id;
      primary = await createWarehouseFixture();
      sellerId = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      staffId = await principals.platformUser('WAREHOUSE_STAFF');
      managerId = await principals.platformUser('WAREHOUSE_MANAGER');
      opsId = await principals.platformUser('OPS_DISPATCHER');
      for (const platformUserId of [staffId, managerId, opsId])
        await principals.assignWarehouse(platformUserId, primary.warehouse.id);
      carrierId = (
        await owner.carrier.create({
          data: {
            id: randomUUID(),
            code: randomUUID(),
            name: 'Synthetic recall carrier',
          },
        })
      ).id;
      carrierServiceId = (
        await owner.carrierService.create({
          data: {
            id: randomUUID(),
            carrierId,
            code: 'SYNTHETIC',
            name: 'Synthetic service',
            transportMode: 'ROAD',
            volumetricDivisor: 5000,
          },
        })
      ).id;
      carrierAccountId = (
        await owner.carrierAccount.create({
          data: {
            id: randomUUID(),
            warehouseId: primary.warehouse.id,
            carrierId,
            environment: 'SANDBOX',
            authType: 'API_TOKEN',
            encryptedCredentials: { fixture: true },
            maskedPreview: 'synthetic',
            pickupMapping: {},
            status: 'CONNECTED',
            keyVersion: 'synthetic',
          },
        })
      ).id;
      for (const code of ['DELIVERED', 'P3_DELIVERED'])
        await owner.standardShipmentStatus.upsert({
          where: { code },
          create: { code, name: `Synthetic ${code}`, isTerminal: true },
          update: {},
        });
      recall = new LotRecallService(app, clock);
      trace = new LotTraceService(app);
      picker = new PrismaInventoryFacade(app, clock);
    });

    afterAll(async () => {
      await app?.$disconnect();
      await owner?.$disconnect();
    });

    describe('LotRecallService.recall', () => {
      it('releases unpicked holds and reallocates the same tenant and warehouse by FEFO', async () => {
        const f = await fixture(0);
        const hold = await createHold(f, 4);
        const early = await alternative(f, {
          firstReceivedAt: new Date(Date.now() - 7200000),
        });
        const late = await alternative(f, {
          firstReceivedAt: new Date(Date.now() - 3600000),
        });
        const stockCountBefore = await owner.inventoryStock.count({
          where: { tenantId, productId: f.product.id },
        });

        const result = await recall.recall(
          f.lot.id,
          recallCommand(),
          platform('recall.update', 'ops'),
        );

        expect(result).toMatchObject({
          id: f.lot.id,
          version: 2,
          status: 'RECALLED',
          releasedQty: 4,
          reallocatedQty: 4,
          recoveryCount: 0,
        });
        expect(
          await owner.productLot.findUniqueOrThrow({ where: { id: f.lot.id } }),
        ).toMatchObject({ status: 'RECALLED', version: 2 });
        const released = await owner.inventoryReservation.findUniqueOrThrow({
          where: { id: hold.id },
        });
        expect(released.status).toBe('RELEASED');
        expect(released.reallocationRequiredAt).not.toBeNull();
        expect(
          await owner.fulfillmentItemLot.findUniqueOrThrow({
            where: { id: f.source.id },
          }),
        ).toMatchObject({
          lotId: f.lot.id,
          stockId: f.stock.id,
          allocatedQty: 4,
          pickedQty: 0,
          returnedQty: 0,
        });
        const replacement = await owner.inventoryReservation.findFirstOrThrow({
          where: { fulfillmentOrderId: f.parcel.id, status: 'ACTIVE' },
        });
        expect(replacement).toMatchObject({
          stockId: early.stock.id,
          qty: 4,
          warehouseId: primary.warehouse.id,
        });
        expect(replacement.expiresAt?.getTime()).toBeGreaterThan(
          Date.now() + 25 * 60000,
        );
        const replacementLotId = replacement.fulfillmentItemLotId;
        expect(replacementLotId).not.toBeNull();
        if (!replacementLotId) return;
        expect(
          await owner.fulfillmentItemLot.findUniqueOrThrow({
            where: { id: replacementLotId },
          }),
        ).toMatchObject({
          lotId: early.lot.id,
          warehouseId: primary.warehouse.id,
          allocatedQty: 4,
          pickedQty: 0,
        });
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: early.stock.id },
            })
          ).reservedQty,
        ).toBe(4);
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: late.stock.id },
            })
          ).reservedQty,
        ).toBe(0);
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: f.stock.id },
            })
          ).reservedQty,
        ).toBe(0);
        expect(
          await owner.inventoryStock.count({
            where: { tenantId, productId: f.product.id },
          }),
        ).toBe(stockCountBefore);
        expect(
          (
            await owner.inventoryTransaction.findMany({
              where: {
                tenantId,
                refType: 'inventory_reservation',
                refId: hold.id,
              },
            })
          ).map((row) => row.type),
        ).toEqual(['RELEASE']);
        expect(
          (
            await owner.inventoryTransaction.findMany({
              where: {
                tenantId,
                refType: 'inventory_reservation',
                refId: replacement.id,
              },
            })
          ).map((row) => row.type),
        ).toEqual(['RESERVE']);
        const [event] = await owner.outboxEvent.findMany({
          where: { tenantId, aggregateId: f.lot.id, type: 'lot.recalled' },
        });
        expect(event).toMatchObject({
          tenantId,
          ownerScope: 'TENANT',
          warehouseId: primary.warehouse.id,
          aggregateType: 'lot',
        });
        const payload = jsonField(event?.payload, 'payload');
        expect(jsonField(payload, 'releasedQty')).toBe(4);
        expect(jsonField(payload, 'reallocatedQty')).toBe(4);
        expect(jsonField(payload, 'recoveryCount')).toBe(0);
      });

      it('rolls back every ledger, hold and outbox effect when a later hold cannot be released', async () => {
        const f = await fixture(0);
        const secondBin = await createBin(primary.warehouse, primary.zone);
        const secondStock = await createStock(
          primary.warehouse,
          f.product.id,
          f.lot.id,
          secondBin.id,
          10,
        );
        const secondSource = await owner.fulfillmentItemLot.create({
          data: {
            id: randomUUID(),
            tenantId,
            fulfillmentItemId: f.item.id,
            stockId: secondStock.id,
            lotId: f.lot.id,
            binId: secondBin.id,
            warehouseId: primary.warehouse.id,
            productId: f.product.id,
            allocatedQty: 4,
            pickedQty: 0,
            returnedQty: 0,
          },
        });
        await owner.inventoryStock.update({
          where: { id: secondStock.id },
          data: { reservedQty: 1 },
        });
        const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
        const firstHoldId = `00000000-0000-4000-8000-${suffix}`;
        const corruptHoldId = `00000000-0000-4000-9000-${suffix}`;
        await createHold(f, 4, 'ACTIVE', firstHoldId);
        await owner.inventoryReservation.create({
          data: {
            id: corruptHoldId,
            tenantId,
            warehouseId: primary.warehouse.id,
            productId: f.product.id,
            fulfillmentOrderId: f.parcel.id,
            stockId: secondStock.id,
            fulfillmentItemLotId: secondSource.id,
            qty: 4,
            status: 'ACTIVE',
            expiresAt: new Date(Date.now() + 1800000),
            operationKey: randomUUID(),
          },
        });
        const operationId = randomUUID();

        await expect(
          recall.recall(
            f.lot.id,
            { operationId, expectedVersion: 1, reason: 'Synthetic rollback' },
            platform('recall.update', 'ops'),
          ),
        ).rejects.toMatchObject({ code: 'INVENTORY.SOURCE_MISMATCH' });

        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: f.stock.id },
            })
          ).reservedQty,
        ).toBe(4);
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: secondStock.id },
            })
          ).reservedQty,
        ).toBe(1);
        expect(
          (
            await owner.inventoryReservation.findUniqueOrThrow({
              where: { id: firstHoldId },
            })
          ).status,
        ).toBe('ACTIVE');
        expect(
          (
            await owner.inventoryReservation.findUniqueOrThrow({
              where: { id: corruptHoldId },
            })
          ).status,
        ).toBe('ACTIVE');
        expect(
          await owner.productLot.findUniqueOrThrow({ where: { id: f.lot.id } }),
        ).toMatchObject({ status: 'SELLABLE', version: 1, recalledAt: null });
        expect(
          await owner.outboxEvent.count({
            where: { tenantId, aggregateId: f.lot.id, type: 'lot.recalled' },
          }),
        ).toBe(0);
        expect(
          await owner.inventoryOperationRecord.count({
            where: { tenantId, operationKey: `workflow:${operationId}` },
          }),
        ).toBe(0);
        expect(
          await owner.inventoryTransaction.count({
            where: {
              tenantId,
              stockId: { in: [f.stock.id, secondStock.id] },
            },
          }),
        ).toBe(0);
        expect(
          await owner.operationalException.count({
            where: { tenantId, correlationId: f.lot.id },
          }),
        ).toBe(0);
      });

      it('keeps picked provenance and opens one recovery exception instead of cancelling delivered goods', async () => {
        const f = await fixture(4);

        const result = await recall.recall(
          f.lot.id,
          recallCommand({ reason: 'Synthetic picked recovery' }),
          platform('recall.update', 'ops'),
        );

        expect(result).toMatchObject({
          status: 'RECALLED',
          releasedQty: 0,
          reallocatedQty: 0,
          recoveryCount: 1,
        });
        expect(
          await owner.fulfillmentItemLot.findUniqueOrThrow({
            where: { id: f.source.id },
          }),
        ).toMatchObject({
          lotId: f.lot.id,
          allocatedQty: 4,
          pickedQty: 4,
          returnedQty: 0,
        });
        expect(
          await owner.fulfillmentOrder.findUniqueOrThrow({
            where: { id: f.parcel.id },
          }),
        ).toMatchObject({ status: 'PACKED' });
        expect(
          await owner.operationalException.findFirstOrThrow({
            where: {
              tenantId,
              aggregateId: f.parcel.id,
              reasonCode: 'RECALL_RECOVERY',
            },
          }),
        ).toMatchObject({
          status: 'OPEN',
          aggregateType: 'recall_parcel',
          correlationId: f.lot.id,
          warehouseId: primary.warehouse.id,
        });
        expect(
          await owner.inventoryTransaction.count({
            where: {
              tenantId,
              stockId: f.stock.id,
              type: { in: ['RELEASE', 'RESERVE'] },
            },
          }),
        ).toBe(0);
      });

      it('releases holds but opens a shortage exception when only other-warehouse stock exists', async () => {
        const f = await fixture(0);
        const firstHold = await createHold(f, 2);
        const secondHold = await createHold(f, 2);
        const foreign = await createWarehouseFixture();
        const foreignStock = await alternative(f, {
          warehouse: foreign.warehouse,
          zone: foreign.zone,
          bin: foreign.bin,
          onHandQty: 10,
        });
        const stockCountBefore = await owner.inventoryStock.count({
          where: { tenantId, productId: f.product.id },
        });

        const result = await recall.recall(
          f.lot.id,
          recallCommand({ reason: 'Synthetic cross warehouse shortage' }),
          platform('recall.update', 'ops'),
        );

        expect(result).toMatchObject({
          releasedQty: 4,
          reallocatedQty: 0,
          recoveryCount: 1,
        });
        const releasedHolds = await owner.inventoryReservation.findMany({
          where: { id: { in: [firstHold.id, secondHold.id] } },
          select: { status: true },
        });
        expect(releasedHolds).toHaveLength(2);
        expect(releasedHolds.every((hold) => hold.status === 'RELEASED')).toBe(
          true,
        );
        expect(
          await owner.operationalException.count({
            where: {
              tenantId,
              aggregateId: f.parcel.id,
              reasonCode: 'RECALL_STOCK_SHORTAGE',
            },
          }),
        ).toBe(1);
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: f.stock.id },
            })
          ).reservedQty,
        ).toBe(0);
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: foreignStock.stock.id },
            })
          ).reservedQty,
        ).toBe(0);
        expect(
          await owner.fulfillmentItemLot.count({
            where: {
              tenantId,
              fulfillmentItemId: f.item.id,
              lotId: { not: f.lot.id },
            },
          }),
        ).toBe(0);
        expect(
          await owner.inventoryStock.count({
            where: { tenantId, productId: f.product.id },
          }),
        ).toBe(stockCountBefore);
      });

      it('replays a committed recall without another effect and rejects changed or revoked replays', async () => {
        const f = await fixture(0);
        const hold = await createHold(f, 4);
        const replacement = await alternative(f);
        const input = recallCommand({ reason: 'Synthetic replay recall' });
        const first = await recall.recall(
          f.lot.id,
          input,
          platform('recall.update', 'ops'),
        );
        const snapshot = async () => ({
          ledger: await owner.inventoryTransaction.count({
            where: {
              tenantId,
              stockId: { in: [f.stock.id, replacement.stock.id] },
            },
          }),
          outbox: await owner.outboxEvent.count({
            where: { tenantId, aggregateId: f.lot.id, type: 'lot.recalled' },
          }),
          reservations: await owner.inventoryReservation.count({
            where: { tenantId, fulfillmentOrderId: f.parcel.id },
          }),
          exceptions: await owner.operationalException.count({
            where: { tenantId, correlationId: f.lot.id },
          }),
        });
        const before = await snapshot();

        expect(
          await recall.recall(
            f.lot.id,
            input,
            platform('recall.update', 'ops'),
          ),
        ).toEqual(first);
        expect(await snapshot()).toEqual(before);
        await expect(
          recall.recall(
            f.lot.id,
            { ...input, reason: 'Different immutable replay content' },
            platform('recall.update', 'ops'),
          ),
        ).rejects.toMatchObject({ code: 'INVENTORY.IDEMPOTENCY_CONFLICT' });
        expect(await snapshot()).toEqual(before);

        await owner.platformUserWarehouse.updateMany({
          where: { platformUserId: opsId, warehouseId: primary.warehouse.id },
          data: { revokedAt: new Date() },
        });
        try {
          await expect(
            recall.recall(f.lot.id, input, platform('recall.update', 'ops')),
          ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
        } finally {
          await owner.platformUserWarehouse.updateMany({
            where: { platformUserId: opsId, warehouseId: primary.warehouse.id },
            data: { revokedAt: null },
          });
        }
        expect(
          await recall.recall(
            f.lot.id,
            input,
            platform('recall.update', 'ops'),
          ),
        ).toEqual(first);
        expect(await snapshot()).toEqual(before);
        expect(
          await owner.inventoryReservation.findUniqueOrThrow({
            where: { id: hold.id },
          }),
        ).toMatchObject({ status: 'RELEASED' });
      });

      it('denies non-Ops, tenant-scoped and unassigned-warehouse actors before changing state', async () => {
        const f = await fixture(0);

        for (const context of [
          platform('recall.update', 'staff'),
          platform('recall.update', 'manager'),
          platform('recall.update', 'ops', randomUUID()),
          seller('recall.update'),
        ])
          await expect(
            recall.recall(f.lot.id, recallCommand(), context),
          ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });

        const foreign = await createWarehouseFixture();
        const foreignStock = await createStock(
          foreign.warehouse,
          f.product.id,
          f.lot.id,
          foreign.bin.id,
          5,
        );
        await expect(
          recall.recall(
            f.lot.id,
            recallCommand(),
            platform('recall.update', 'ops'),
          ),
        ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });

        expect(
          await owner.productLot.findUniqueOrThrow({ where: { id: f.lot.id } }),
        ).toMatchObject({ status: 'SELLABLE', version: 1 });
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: foreignStock.id },
            })
          ).reservedQty,
        ).toBe(0);
        expect(
          await owner.outboxEvent.count({
            where: { tenantId, aggregateId: f.lot.id, type: 'lot.recalled' },
          }),
        ).toBe(0);
      });

      it('rejects a stale expected version without touching the lot', async () => {
        const f = await fixture(0);

        await expect(
          recall.recall(
            f.lot.id,
            recallCommand({ expectedVersion: 2 }),
            platform('recall.update', 'ops'),
          ),
        ).rejects.toMatchObject({ code: 'INVENTORY.STALE_VERSION' });

        expect(
          await owner.productLot.findUniqueOrThrow({ where: { id: f.lot.id } }),
        ).toMatchObject({ status: 'SELLABLE', version: 1, recalledAt: null });
        expect(
          await owner.outboxEvent.count({
            where: { tenantId, aggregateId: f.lot.id, type: 'lot.recalled' },
          }),
        ).toBe(0);
      });

      it('does not make a recalled lot allocatable again', async () => {
        const f = await fixture(0);
        const target = await reservableParcel(f);
        await recall.recall(
          f.lot.id,
          recallCommand({ reason: 'Synthetic allocatable rollback' }),
          platform('recall.update', 'ops'),
        );

        await expect(
          picker.reserveFefo(
            {
              tenantId,
              warehouseId: primary.warehouse.id,
              operationKey: `p3-recall:reserve:${randomUUID()}`,
              fulfillmentOrderId: target.parcel.id,
              fulfillmentItemId: target.item.id,
              productId: f.product.id,
              qty: 4,
            },
            platform('inventory.update'),
          ),
        ).rejects.toMatchObject({ code: 'INVENTORY.INSUFFICIENT_STOCK' });
        expect(
          await owner.inventoryReservation.count({
            where: { tenantId, fulfillmentOrderId: target.parcel.id },
          }),
        ).toBe(0);
        expect(
          await owner.fulfillmentItemLot.count({
            where: { tenantId, fulfillmentItemId: target.item.id },
          }),
        ).toBe(0);
      });

      it('serializes a pick racing the recall on the same hold without double effects', async () => {
        const f = await fixture(0);
        const hold = await createHold(f, 4, 'PICK_ASSIGNED');
        const proof = await owner.pickConfirmation.create({
          data: {
            id: randomUUID(),
            tenantId,
            warehouseId: primary.warehouse.id,
            fulfillmentItemLotId: f.source.id,
            qty: 4,
            pickedByPlatformUserId: staffId,
            pickedAt: new Date(),
            operationKey: randomUUID(),
          },
        });
        const replacement = await alternative(f);
        const pickCommand = {
          tenantId,
          warehouseId: primary.warehouse.id,
          operationKey: `p3-recall:pick:${randomUUID()}`,
          reservationId: hold.id,
          pickConfirmationId: proof.id,
        };

        const [recallOutcome, pickOutcome] = await Promise.allSettled([
          recall.recall(
            f.lot.id,
            recallCommand({ reason: 'Synthetic recall/pick race' }),
            platform('recall.update', 'ops'),
          ),
          picker.consume(pickCommand, platform('inventory.update')),
        ]);

        expect(recallOutcome.status).toBe('fulfilled');
        if (recallOutcome.status !== 'fulfilled') return;
        expect(recallOutcome.value).toMatchObject({ status: 'RECALLED' });
        const stock = await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        });
        const reservation = await owner.inventoryReservation.findUniqueOrThrow({
          where: { id: hold.id },
        });
        const holdLedger = await owner.inventoryTransaction.findMany({
          where: {
            tenantId,
            refType: 'inventory_reservation',
            refId: hold.id,
          },
          select: { type: true },
        });
        const pickLedger = await owner.inventoryTransaction.findMany({
          where: { tenantId, refType: 'pick_confirmation', refId: proof.id },
          select: { type: true },
        });
        const recoveryCount = await owner.operationalException.count({
          where: {
            tenantId,
            aggregateId: f.parcel.id,
            reasonCode: 'RECALL_RECOVERY',
          },
        });
        const replacementStock = await owner.inventoryStock.findUniqueOrThrow({
          where: { id: replacement.stock.id },
        });

        if (pickOutcome.status === 'fulfilled') {
          expect(recallOutcome.value).toMatchObject({
            releasedQty: 0,
            reallocatedQty: 0,
            recoveryCount: 1,
          });
          expect(stock).toMatchObject({ onHandQty: 6, reservedQty: 0 });
          expect(reservation.status).toBe('CONSUMED');
          expect(holdLedger).toHaveLength(0);
          expect(pickLedger.map((row) => row.type)).toEqual(['PICK']);
          expect(recoveryCount).toBe(1);
          expect(replacementStock.reservedQty).toBe(0);
        } else {
          expect(pickOutcome.reason).toMatchObject({
            code: expect.stringMatching(/^INVENTORY\./),
          });
          expect(recallOutcome.value).toMatchObject({
            releasedQty: 4,
            reallocatedQty: 4,
            recoveryCount: 0,
          });
          expect(stock).toMatchObject({ onHandQty: 10, reservedQty: 0 });
          expect(reservation.status).toBe('RELEASED');
          expect(holdLedger.map((row) => row.type)).toEqual(['RELEASE']);
          expect(pickLedger).toHaveLength(0);
          expect(recoveryCount).toBe(0);
          expect(replacementStock.reservedQty).toBe(4);
          expect(
            await owner.inventoryReservation.count({
              where: {
                tenantId,
                fulfillmentOrderId: f.parcel.id,
                status: 'PICK_ASSIGNED',
                stockId: replacement.stock.id,
              },
            }),
          ).toBe(1);
        }
      });

      it('treats a committed pick as unrecoverable provenance instead of releasing its hold', async () => {
        const f = await fixture(0);
        const hold = await createHold(f, 4, 'PICK_ASSIGNED');
        const proof = await owner.pickConfirmation.create({
          data: {
            id: randomUUID(),
            tenantId,
            warehouseId: primary.warehouse.id,
            fulfillmentItemLotId: f.source.id,
            qty: 4,
            pickedByPlatformUserId: staffId,
            pickedAt: new Date(),
            operationKey: randomUUID(),
          },
        });
        const alternativeStock = await alternative(f);
        await picker.consume(
          {
            tenantId,
            warehouseId: primary.warehouse.id,
            operationKey: `p3-recall:pre-pick:${randomUUID()}`,
            reservationId: hold.id,
            pickConfirmationId: proof.id,
          },
          platform('inventory.update'),
        );

        const result = await recall.recall(
          f.lot.id,
          recallCommand({ reason: 'Synthetic committed pick recall' }),
          platform('recall.update', 'ops'),
        );

        expect(result).toMatchObject({
          releasedQty: 0,
          reallocatedQty: 0,
          recoveryCount: 1,
        });
        expect(
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          }),
        ).toMatchObject({ onHandQty: 6, reservedQty: 0 });
        expect(
          await owner.inventoryReservation.findUniqueOrThrow({
            where: { id: hold.id },
          }),
        ).toMatchObject({ status: 'CONSUMED' });
        expect(
          await owner.inventoryTransaction.count({
            where: {
              tenantId,
              refType: 'inventory_reservation',
              refId: hold.id,
            },
          }),
        ).toBe(0);
        expect(
          await owner.inventoryTransaction.count({
            where: {
              tenantId,
              refType: 'pick_confirmation',
              refId: proof.id,
              type: 'PICK',
            },
          }),
        ).toBe(1);
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: alternativeStock.stock.id },
            })
          ).reservedQty,
        ).toBe(0);
        expect(
          await owner.operationalException.count({
            where: {
              tenantId,
              aggregateId: f.parcel.id,
              reasonCode: 'RECALL_RECOVERY',
            },
          }),
        ).toBe(1);
      });

      it('releases an assigned but unpicked hold and preserves its assignment on replacement', async () => {
        const f = await fixture(0);
        const hold = await createHold(f, 4, 'PICK_ASSIGNED');
        const replacement = await alternative(f);

        const result = await recall.recall(
          f.lot.id,
          recallCommand({ reason: 'Synthetic assigned hold recall' }),
          platform('recall.update', 'ops'),
        );

        expect(result).toMatchObject({
          releasedQty: 4,
          reallocatedQty: 4,
          recoveryCount: 0,
        });
        expect(
          await owner.inventoryReservation.findUniqueOrThrow({
            where: { id: hold.id },
          }),
        ).toMatchObject({
          status: 'RELEASED',
          reallocationRequiredAt: expect.any(Date),
        });
        const created = await owner.inventoryReservation.findFirstOrThrow({
          where: {
            tenantId,
            fulfillmentOrderId: f.parcel.id,
            status: 'PICK_ASSIGNED',
          },
        });
        expect(created).toMatchObject({
          stockId: replacement.stock.id,
          qty: 4,
        });
        expect(created.assignedAt).not.toBeNull();
        expect(created.expiresAt).toBeNull();
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: replacement.stock.id },
            })
          ).reservedQty,
        ).toBe(4);
      });

      it('releases unpicked holds while keeping picked provenance in the same recalled lot', async () => {
        const f = await fixture(0);
        const hold = await createHold(f, 4);
        const replacement = await alternative(f);
        const pickedParent = await owner.order.create({
          data: {
            id: randomUUID(),
            tenantId,
            externalOrderCode: randomUUID(),
            sourceChannel: 'SYNTHETIC',
            recipientName: 'Synthetic mixed recall person',
            recipientPhone: '0000000123',
            recipientAddress: 'Synthetic mixed recall address',
            toProvinceCode: '01',
            toWardCode: '00001',
            declaredValue: 0,
            codAmount: 0,
            totalAmount: 0,
            shippingFeePayer: 'SENDER',
            customerShippingFee: 0,
            status: 'DELIVERED',
          },
        });
        const pickedOrderItem = await owner.orderItem.create({
          data: {
            id: randomUUID(),
            tenantId,
            orderId: pickedParent.id,
            productId: f.product.id,
            qty: 2,
            unitPrice: 0,
          },
        });
        const pickedParcel = await owner.fulfillmentOrder.create({
          data: {
            id: randomUUID(),
            tenantId,
            parentOrderId: pickedParent.id,
            warehouseId: primary.warehouse.id,
            sequenceNo: 1,
            codAmount: 0,
            chargeableWeightG: 200,
            status: 'PACKED',
          },
        });
        const pickedItem = await owner.fulfillmentOrderItem.create({
          data: {
            id: randomUUID(),
            tenantId,
            fulfillmentOrderId: pickedParcel.id,
            productId: f.product.id,
            qty: 2,
            warehouseId: primary.warehouse.id,
            parentOrderItemId: pickedOrderItem.id,
          },
        });
        const pickedSource = await owner.fulfillmentItemLot.create({
          data: {
            id: randomUUID(),
            tenantId,
            fulfillmentItemId: pickedItem.id,
            stockId: f.stock.id,
            lotId: f.lot.id,
            binId: f.bin.id,
            warehouseId: primary.warehouse.id,
            productId: f.product.id,
            allocatedQty: 2,
            pickedQty: 2,
            returnedQty: 0,
          },
        });

        const result = await recall.recall(
          f.lot.id,
          recallCommand({ reason: 'Synthetic mixed recall' }),
          platform('recall.update', 'ops'),
        );

        expect(result).toMatchObject({
          releasedQty: 4,
          reallocatedQty: 4,
          recoveryCount: 1,
        });
        expect(
          await owner.inventoryReservation.findUniqueOrThrow({
            where: { id: hold.id },
          }),
        ).toMatchObject({ status: 'RELEASED' });
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: replacement.stock.id },
            })
          ).reservedQty,
        ).toBe(4);
        expect(
          await owner.fulfillmentItemLot.findUniqueOrThrow({
            where: { id: pickedSource.id },
          }),
        ).toMatchObject({ lotId: f.lot.id, pickedQty: 2, returnedQty: 0 });
        expect(
          await owner.fulfillmentOrder.findUniqueOrThrow({
            where: { id: pickedParcel.id },
          }),
        ).toMatchObject({ status: 'PACKED' });
        expect(
          await owner.operationalException.count({
            where: {
              tenantId,
              aggregateId: pickedParcel.id,
              reasonCode: 'RECALL_RECOVERY',
            },
          }),
        ).toBe(1);
      });

      it('keeps a concurrently reserved hold consistent when the recall wins or loses the race', async () => {
        const f = await fixture(0);
        const target = await reservableParcel(f);
        const replacement = await alternative(f);

        const [recallOutcome, reserveOutcome] = await Promise.allSettled([
          recall.recall(
            f.lot.id,
            recallCommand({ reason: 'Synthetic reserve recall race' }),
            platform('recall.update', 'ops'),
          ),
          picker.reserveFefo(
            {
              tenantId,
              warehouseId: primary.warehouse.id,
              operationKey: `p3-recall:race-reserve:${randomUUID()}`,
              fulfillmentOrderId: target.parcel.id,
              fulfillmentItemId: target.item.id,
              productId: f.product.id,
              qty: 4,
            },
            platform('inventory.update'),
          ),
        ]);

        expect(recallOutcome.status).toBe('fulfilled');
        if (recallOutcome.status !== 'fulfilled') return;
        expect(
          await owner.inventoryReservation.count({
            where: {
              tenantId,
              status: { in: ['ACTIVE', 'PICK_ASSIGNED'] },
              orcaFulfillmentItemLot: { lotId: f.lot.id },
            },
          }),
        ).toBe(0);
        expect(
          (
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: f.stock.id },
            })
          ).reservedQty,
        ).toBe(0);
        const targetReservations = await owner.inventoryReservation.findMany({
          where: { tenantId, fulfillmentOrderId: target.parcel.id },
        });
        if (reserveOutcome.status === 'fulfilled') {
          expect(recallOutcome.value).toMatchObject({
            releasedQty: 4,
            reallocatedQty: 4,
            recoveryCount: 0,
          });
          expect(recallOutcome.value.id).toBe(f.lot.id);
          expect(targetReservations).toHaveLength(2);
          expect(
            targetReservations.filter((row) => row.status === 'RELEASED'),
          ).toHaveLength(1);
          expect(
            targetReservations.filter(
              (row) =>
                row.status === 'ACTIVE' && row.stockId === replacement.stock.id,
            ),
          ).toHaveLength(1);
          expect(
            (
              await owner.inventoryStock.findUniqueOrThrow({
                where: { id: replacement.stock.id },
              })
            ).reservedQty,
          ).toBe(4);
        } else {
          expect(reserveOutcome.reason).toMatchObject({
            code: 'INVENTORY.INSUFFICIENT_STOCK',
          });
          expect(recallOutcome.value).toMatchObject({
            releasedQty: 0,
            reallocatedQty: 0,
            recoveryCount: 0,
          });
          expect(targetReservations).toHaveLength(0);
          expect(
            (
              await owner.inventoryStock.findUniqueOrThrow({
                where: { id: replacement.stock.id },
              })
            ).reservedQty,
          ).toBe(0);
        }
      });
    });

    describe('LotTraceService.trace', () => {
      it('pages lot and parcel traces over a stable cursor without loss or duplication', async () => {
        const corpus = await deliveredCorpus();

        const first = await trace.trace(
          'lot',
          corpus.lot.id,
          platform('trace.read', 'ops'),
        );
        expect(first.items).toHaveLength(PAGE_SIZE);
        expect(first.nextCursor).not.toBeNull();
        const cursor = first.nextCursor;
        if (!cursor) return;
        const second = await trace.trace(
          'lot',
          corpus.lot.id,
          platform('trace.read', 'ops'),
          cursor,
        );
        expect(second.items).toHaveLength(CORPUS_SIZE - PAGE_SIZE);
        expect(second.nextCursor).toBeNull();

        const tracedIds = [...first.items, ...second.items].map(
          (item) => item.id,
        );
        expect(new Set(tracedIds).size).toBe(CORPUS_SIZE);
        expect(new Set(tracedIds)).toEqual(
          new Set(corpus.parcels.map((parcel) => parcel.fulfillmentItemLotId)),
        );
        expect(second.items.every((item) => item.id > cursor)).toBe(true);

        const head = first.items.at(0);
        expect(head).toBeDefined();
        if (!head) return;
        expect(head).toMatchObject({
          lotId: corpus.lot.id,
          lotStatus: 'SELLABLE',
          lotVersion: 1,
          sku: corpus.product.sku,
          binCode: corpus.bin.code,
          allocatedQty: 1,
          pickedQty: 1,
          returnedQty: 0,
          status: 'PACKED',
          picks: [],
        });
        expect(
          corpus.parcels.some(
            (parcel) => parcel.fulfillmentItemLotId === head.id,
          ),
        ).toBe(true);
        expect(head.shipments).toHaveLength(1);
        const shipment = head.shipments.at(0);
        expect(shipment).toMatchObject({ status: 'P3_DELIVERED' });
        expect(shipment?.deliveredAt).toMatch(/Z$/);

        const parcel = corpus.parcels.at(0);
        if (!parcel) throw new Error('Delivered corpus parcel required');
        const parcelPage = await trace.trace(
          'parcel',
          parcel.parcelId,
          platform('trace.read', 'manager'),
        );
        expect(parcelPage).toMatchObject({ nextCursor: null });
        expect(parcelPage.items).toHaveLength(1);
        expect(parcelPage.items[0]).toMatchObject({
          id: parcel.fulfillmentItemLotId,
          fulfillmentOrderId: parcel.parcelId,
          orderId: parcel.orderId,
        });
      });

      it('pages the backward parcel trace over a stable cursor without loss or duplication', async () => {
        const corpus = await parcelTraceCorpus();

        const first = await trace.trace(
          'parcel',
          corpus.parcelId,
          platform('trace.read', 'manager'),
        );
        expect(first.items).toHaveLength(PAGE_SIZE);
        expect(first.nextCursor).not.toBeNull();
        const cursor = first.nextCursor;
        if (!cursor) return;
        const second = await trace.trace(
          'parcel',
          corpus.parcelId,
          platform('trace.read', 'ops'),
          cursor,
        );
        expect(second.items).toHaveLength(CORPUS_SIZE - PAGE_SIZE);
        expect(second.nextCursor).toBeNull();

        const tracedIds = [...first.items, ...second.items].map(
          (item) => item.id,
        );
        expect(new Set(tracedIds).size).toBe(CORPUS_SIZE);
        expect(new Set(tracedIds)).toEqual(
          new Set(corpus.fulfillmentItemLotIds),
        );
        expect(
          [...first.items, ...second.items].every(
            (item) => item.fulfillmentOrderId === corpus.parcelId,
          ),
        ).toBe(true);
      });
    });

    describe('LotTraceService.affected', () => {
      it('masks contacts and audits every cursor page without raw PII', async () => {
        const corpus = await deliveredCorpus();

        const first = await trace.affected(
          corpus.lot.id,
          platform('trace.read', 'ops'),
        );
        expect(first.items).toHaveLength(PAGE_SIZE);
        expect(first.nextCursor).not.toBeNull();
        const cursor = first.nextCursor;
        if (!cursor) return;
        const second = await trace.affected(
          corpus.lot.id,
          platform('trace.read', 'ops'),
          cursor,
        );
        expect(second.items).toHaveLength(CORPUS_SIZE - PAGE_SIZE);
        expect(second.nextCursor).toBeNull();
        expect(second.items.every((item) => item.id > cursor)).toBe(true);

        const affectedIds = [...first.items, ...second.items].map(
          (item) => item.id,
        );
        expect(new Set(affectedIds).size).toBe(CORPUS_SIZE);
        expect(new Set(affectedIds)).toEqual(
          new Set(corpus.parcels.map((parcel) => parcel.fulfillmentItemLotId)),
        );
        for (const item of [...first.items, ...second.items]) {
          expect(Object.keys(item).sort()).toEqual([
            'id',
            'name',
            'orderId',
            'parcelId',
            'phone',
            'qty',
          ]);
          expect(item.name).toBe('C***');
          expect(item.phone).toBe('*******777');
          expect(item.qty).toBe(1);
        }
        const responseText = JSON.stringify([first, second]);
        expect(responseText).not.toContain('Cursor Synthetic Name');
        expect(responseText).not.toContain('0999888777');
        expect(responseText).not.toContain('Synthetic cursor address');

        const audits = await owner.outboxEvent.findMany({
          where: { type: 'recall.exported', aggregateId: corpus.lot.id },
        });
        expect(audits).toHaveLength(2);
        const firstAudit = audits.find(
          (audit) => jsonField(audit.payload, 'cursor') === null,
        );
        const secondAudit = audits.find(
          (audit) => jsonField(audit.payload, 'cursor') === cursor,
        );
        expect(firstAudit).toBeDefined();
        expect(secondAudit).toBeDefined();
        if (!firstAudit || !secondAudit) return;
        expect(firstAudit).toMatchObject({
          ownerScope: 'PLATFORM',
          tenantId: null,
          warehouseId: primary.warehouse.id,
          aggregateType: 'recall_export',
        });
        const firstPayload = firstAudit.payload;
        expect(jsonField(firstPayload, 'actorId')).toBe(opsId);
        expect(stringArrayField(firstPayload, 'rowIds')).toEqual(
          first.items.map((item) => item.id),
        );
        const secondPayload = secondAudit.payload;
        expect(stringArrayField(secondPayload, 'rowIds')).toEqual(
          second.items.map((item) => item.id),
        );
        const auditText = JSON.stringify(audits);
        expect(auditText).not.toContain('Cursor Synthetic Name');
        expect(auditText).not.toContain('0999888777');
        expect(auditText).not.toContain('Synthetic cursor address');
      });
    });

    describe('LotTraceService.notify', () => {
      it('deduplicates customer notices deterministically across cursor pages', async () => {
        const corpus = await deliveredCorpus();
        const recallResult = await recall.recall(
          corpus.lot.id,
          recallCommand({ reason: 'Synthetic notified recall' }),
          platform('recall.update', 'ops'),
        );
        expect(recallResult).toMatchObject({
          status: 'RECALLED',
          recoveryCount: CORPUS_SIZE,
        });
        const version = recallResult.version;
        const firstInput = {
          operationId: randomUUID(),
          expectedVersion: version,
        };

        const first = await trace.notify(
          corpus.lot.id,
          firstInput,
          platform('recall.update', 'ops'),
        );
        expect(first).toMatchObject({
          queued: PAGE_SIZE,
          examined: PAGE_SIZE,
        });
        expect(first.nextCursor).not.toBeNull();
        const cursor = first.nextCursor;
        if (!cursor) return;
        const second = await trace.notify(
          corpus.lot.id,
          {
            operationId: randomUUID(),
            expectedVersion: version,
            cursor,
          },
          platform('recall.update', 'ops'),
        );
        expect(second).toMatchObject({
          queued: CORPUS_SIZE - PAGE_SIZE,
          examined: CORPUS_SIZE - PAGE_SIZE,
          nextCursor: null,
        });

        const parcelIds = corpus.parcels.map((parcel) => parcel.parcelId);
        const events = await owner.outboxEvent.findMany({
          where: {
            tenantId,
            type: 'recall.customer_notification',
            aggregateId: { in: parcelIds },
          },
          orderBy: { id: 'asc' },
        });
        expect(events).toHaveLength(CORPUS_SIZE);
        expect(new Set(events.map((event) => event.id)).size).toBe(CORPUS_SIZE);
        expect(new Set(events.map((event) => event.aggregateId))).toEqual(
          new Set(parcelIds),
        );
        for (const event of events) {
          expect(event).toMatchObject({
            ownerScope: 'TENANT',
            tenantId,
            warehouseId: primary.warehouse.id,
            aggregateType: 'recall_notification',
          });
          const payload = jsonField(event.payload, 'payload');
          expect(jsonField(payload, 'lotId')).toBe(corpus.lot.id);
          expect(jsonField(payload, 'qty')).toBe(1);
          expect(jsonKeys(payload)).toEqual([
            'lotId',
            'orderId',
            'parcelId',
            'qty',
          ]);
        }
        const eventText = JSON.stringify(events);
        expect(eventText).not.toContain('Cursor Synthetic Name');
        expect(eventText).not.toContain('0999888777');
        expect(eventText).not.toContain('Synthetic cursor address');

        const idsBefore = events.map((event) => event.id).sort();
        expect(
          await trace.notify(
            corpus.lot.id,
            firstInput,
            platform('recall.update', 'ops'),
          ),
        ).toEqual(first);
        const rerun = await trace.notify(
          corpus.lot.id,
          { operationId: randomUUID(), expectedVersion: version },
          platform('recall.update', 'ops'),
        );
        expect(rerun).toMatchObject({ queued: 0, examined: PAGE_SIZE });
        const eventsAfter = await owner.outboxEvent.findMany({
          where: {
            tenantId,
            type: 'recall.customer_notification',
            aggregateId: { in: parcelIds },
          },
          orderBy: { id: 'asc' },
        });
        expect(eventsAfter).toHaveLength(CORPUS_SIZE);
        expect(eventsAfter.map((event) => event.id).sort()).toEqual(idsBefore);
      });

      it('denies unauthorized notice and trace actors and non-recalled lots', async () => {
        const f = await fixture(0);
        const input = { operationId: randomUUID(), expectedVersion: 1 };

        for (const context of [
          platform('trace.read', 'staff'),
          platform('trace.read', 'manager'),
          seller('trace.read'),
          platform('trace.read', 'ops', randomUUID()),
        ])
          await expect(
            trace.trace('lot', f.lot.id, context),
          ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
        await expect(
          trace.trace('parcel', f.parcel.id, platform('trace.read', 'staff')),
        ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
        await expect(
          trace.affected(f.lot.id, platform('trace.read', 'manager')),
        ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
        await expect(
          trace.notify(f.lot.id, input, platform('recall.update', 'manager')),
        ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
        await expect(
          trace.notify(f.lot.id, input, platform('recall.update', 'ops')),
        ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_STATE' });

        await owner.platformUserWarehouse.updateMany({
          where: { platformUserId: opsId, warehouseId: primary.warehouse.id },
          data: { revokedAt: new Date() },
        });
        try {
          await expect(
            trace.trace('lot', f.lot.id, platform('trace.read', 'ops')),
          ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
        } finally {
          await owner.platformUserWarehouse.updateMany({
            where: { platformUserId: opsId, warehouseId: primary.warehouse.id },
            data: { revokedAt: null },
          });
        }
      });
    });
  },
);
