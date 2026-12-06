import 'reflect-metadata';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { Queue, QueueEvents, RedisConnection, Worker } from 'bullmq';
import {
  Prisma,
  PrismaClient,
  type Carrier,
  type CarrierService,
  type CarrierAccount,
} from '@prisma/client';
import {
  AllocationModule,
  AllocationService,
  PickingService,
  PackingService,
  PickWaveRequestService,
  AllocationRelay,
  AllocationProcessor,
  PickWaveProcessor,
} from '@orca/allocation';
import {
  PrismaService,
  type OrcaRlsContext,
  type OrcaDatabaseContext,
} from '@orca/db';
import {
  CarrierWebhookService,
  CarrierWebhookSettingsService,
  TrackingIngestService,
} from '@orca/tracking';
import { RulesModule } from '@orca/rules';
import { RatingModule } from '@orca/rating';
import {
  BillingFacade,
  DebtPaymentService,
  SepayWebhookService,
} from '@orca/billing';
import {
  AllocationStockReader,
  InventoryFacade,
  CancellationPutbackService,
} from '@orca/inventory';
import {
  OrderCancellationService,
  CarrierBookingClient,
  Mock3plCarrierBookingClient,
  RoutingCarrierBookingClient,
  RealCarrierBookingClient,
  DispatchProcessor,
  DispatchRelay,
  DispatchRelayQueue,
  DispatchRepository,
  DispatchService,
  RedisCarrierBreaker,
  type CarrierBookingAccount,
  type PackedCarrierParcel,
  type CarrierBookingHttpClient,
  type DispatchJobData,
  CarrierPricingService,
} from '@orca/dispatch';
import {
  DispatchCarrierDirectory,
  CredentialCrypto,
  CarrierEndpointResolver,
  type CarrierRateQuoteService,
} from '@orca/catalog';
import { RatingCache } from '@orca/rating';
import { DispatchRuleReader, RuleEngine } from '@orca/rules';
import {
  AllocationCostPort,
  AllocationPolicyPort,
  EvidenceStorage,
  SHIPMENT_LABEL_QUEUE,
  UploadRateLimiter,
  parseRedisConnection,
} from '@orca/shared';
import { Global, Module, ValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import Redis from 'ioredis';
import { OrderAddressDirectory } from '@orca/catalog';
import {
  OrdersModule,
  OrdersWorkerModule,
  OrdersService,
  OrderLifecycleService,
  OrderPolicyService,
  OrderNormalizerService,
  SellerWithdrawalService,
  ORDER_NORMALIZE_QUEUE,
} from '@orca/orders';
import {
  AuthGuard,
  OrcaActionGuard,
  IamService,
  ApiKeyManagementService,
  type AuthPrincipal,
} from '@orca/iam';
import { PickingController } from './picking.controller';
import { SellerOrdersController } from './seller-orders.controller';
import { SellerWithdrawalController } from './seller-withdrawal.controller';
import { OrderCancellationController } from './order-cancellation.controller';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { createConnection, createServer, type AddressInfo } from 'node:net';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { resolve } from 'node:path';

// Only catalog rate-limit Redis is unused here. BullMQ uses the real disposable Redis below.
@Global()
@Module({
  providers: [
    { provide: Redis, useValue: {} },
    {
      provide: EvidenceStorage,
      useValue: {
        verify: async () => undefined,
        signUpload: async () => ({
          method: 'PUT',
          uploadUrl: 'http://localhost/synthetic',
          expiresInSeconds: 60,
          headers: {},
        }),
        signDownload: async () => ({
          downloadUrl: 'http://localhost/synthetic',
          expiresInSeconds: 60,
        }),
      },
    },
    {
      provide: UploadRateLimiter,
      useValue: {
        consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }),
      },
    },
  ],
  exports: [Redis, EvidenceStorage, UploadRateLimiter],
})
class IntakeCatalogFixtureModule {}

const enabled = process.env['ALLOCATION_TEST_WORKER_URL'];
function url(name: string): string {
  const value = process.env[name];
  if (
    process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
    !value ||
    !new URL(value).pathname.endsWith('_test') ||
    !['127.0.0.1', 'localhost'].includes(new URL(value).hostname)
  )
    throw new Error('Explicit loopback disposable *_test URL is required.');
  return value;
}
const admin = '00000300-0000-0000-0000-000000000001',
  manager = '00000300-0000-0000-0000-000000000003',
  staff = '00000300-0000-0000-0000-000000000004';
(enabled ? describe : describe.skip)(
  'Sprint 5 allocation and picking with real PostgreSQL RLS',
  () => {
    let owner: PrismaClient,
      worker: PrismaService,
      app: PrismaService,
      workerModule: TestingModule,
      appModule: TestingModule,
      allocation: AllocationService,
      picking: PickingService,
      tenantId: string;
    let sellerOwner: string;
    let waveRequests: PickWaveRequestService,
      workerWaves: PickWaveRequestService;
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: url('ALLOCATION_TEST_OWNER_URL') } },
      });
      worker = new PrismaService({
        datasources: { db: { url: url('ALLOCATION_TEST_WORKER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: url('ALLOCATION_TEST_APP_URL') } },
      });
      workerModule = await Test.createTestingModule({
        imports: [
          IntakeCatalogFixtureModule,
          AllocationModule.register([RulesModule, RatingModule]),
        ],
      })
        .overrideProvider(PrismaService)
        .useValue(worker)
        .compile();
      appModule = await Test.createTestingModule({
        imports: [IntakeCatalogFixtureModule, AllocationModule],
      })
        .overrideProvider(PrismaService)
        .useValue(app)
        .compile();
      allocation = workerModule.get(AllocationService);
      picking = appModule.get(PickingService);
      waveRequests = appModule.get(PickWaveRequestService);
      workerWaves = workerModule.get(PickWaveRequestService);
      const tenant = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'Synthetic Sprint 5 seller',
          slug: randomUUID(),
        },
      });
      tenantId = tenant.id;
      sellerOwner = randomUUID();
      await owner.user.create({
        data: {
          id: sellerOwner,
          tenantId,
          email: `${sellerOwner}@example.test`,
          passwordHash: 'synthetic-only',
          fullName: 'Synthetic seller Owner',
        },
      });
      const ownerRole = await owner.role.findUniqueOrThrow({
        where: { code: 'SELLER_OWNER' },
      });
      await owner.userRole.create({
        data: { userId: sellerOwner, roleId: ownerRole.id, tenantId },
      });
      const parent = await owner.subscriptionPlan.create({
        data: {
          id: randomUUID(),
          code: randomUUID(),
          name: 'Synthetic zero-price test plan',
          orderQuota: 100,
          apiCallQuota: 100,
        },
      });
      const plan = await owner.servicePlanVersion.create({
        data: {
          id: randomUUID(),
          planId: parent.id,
          versionNo: 1,
          monthlyFeeVnd: '0',
          salesOrderAllowance: 100,
          storageAllowanceM3: '100',
          warehouseAllowance: 10,
          includedServices: {},
          effectiveFrom: new Date('2026-01-01'),
          publishedByPlatformUserId: admin,
        },
      });
      const tariff = await owner.serviceTariffVersion.create({
        data: {
          id: randomUUID(),
          code: randomUUID(),
          versionNo: 1,
          effectiveFrom: new Date('2026-01-01'),
          status: 'DRAFT',
          publishedByPlatformUserId: admin,
        },
      });
      await owner.serviceTariffLine.create({
        data: {
          id: randomUUID(),
          tariffVersionId: tariff.id,
          feeType: 'PICK_PACK_ORDER',
          unit: 'ORDER',
          lowerBound: 0,
          upperBound: null,
          unitPriceVnd: '1000',
          roundingPolicy: { version: 1, rounding: 'CEIL_VND' },
        },
      });
      await owner.serviceTariffVersion.update({
        where: { id: tariff.id },
        data: { status: 'PUBLISHED' },
      });
      const freight = await owner.sellerFreightTariffVersion.create({
        data: {
          id: randomUUID(),
          code: randomUUID(),
          versionNo: 1,
          effectiveFrom: new Date('2026-01-01'),
          status: 'DRAFT',
          referenceBasis: {},
        },
      });
      for (const [lane, price] of [
        ['INTRA_PROVINCE', '50000'],
        ['INTRA_REGION', '35000'],
        ['INTER_REGION', '20000'],
      ])
        await owner.sellerFreightTariffLine.create({
          data: {
            id: randomUUID(),
            tariffVersionId: freight.id,
            direction: 'OUTBOUND',
            laneCode: lane ?? '',
            minWeightG: 0,
            maxWeightG: null,
            basePriceVnd: price ?? '0',
            stepWeightG: 500,
            stepPriceVnd: '0',
            roundingPolicy: {
              version: 1,
              divisor: 6000,
              roundingGram: 500,
              returnFeeVnd: '0',
              declaredValuePpm: 0,
              includedWeightG: 500,
            },
          },
        });
      await owner.sellerFreightTariffVersion.update({
        where: { id: freight.id },
        data: { status: 'PUBLISHED' },
      });
      const contract = await owner.sellerContract.create({
        data: {
          id: randomUUID(),
          tenantId,
          contractKind: 'CUSTOM',
          agreementVersionRef: 'synthetic-sprint5',
          planVersionId: plan.id,
          serviceTariffVersionId: tariff.id,
          freightTariffVersionId: freight.id,
          status: 'CONFIRMED',
          confirmedByPlatformUserId: admin,
          confirmedAt: new Date(),
          signedEvidenceKey: 'synthetic-only',
          effectiveFrom: new Date('2026-01-01'),
          depositRequiredVnd: '0',
          creditLimitVnd: '1000000',
          claimCapVnd: '1000000',
        },
      });
      await owner.tenant.update({
        where: { id: tenantId },
        data: { currentContractId: contract.id, serviceStatus: 'ACTIVE' },
      });
    });
    beforeEach(async () => {
      const balance = await owner.sellerLedgerEntry.aggregate({
        where: {
          tenantId,
          accountKind: 'OPERATING',
          effectiveAt: { lte: await databaseNow() },
        },
        _sum: { signedAmountVnd: true },
      });
      const amount = balance._sum.signedAmountVnd;
      if (amount?.isNegative()) {
        await owner.sellerLedgerEntry.create({
          data: {
            id: randomUUID(),
            tenantId,
            accountKind: 'OPERATING',
            entryType: 'ADJUST',
            signedAmountVnd: amount.negated(),
            sourceType: 'SYNTHETIC_TEST',
            sourceId: randomUUID(),
            componentKey: 'settle-prior-test-freight',
            effectiveAt: await databaseNow(),
            postedAt: new Date(),
            evidenceRef: 'synthetic-only',
          },
        });
      }
    });
    afterAll(async () => {
      if (owner && tenantId) {
        const summary = {
          tenantId,
          orders: await owner.order.groupBy({
            by: ['status'],
            where: { tenantId },
            _count: true,
          }),
          parcels: await owner.fulfillmentOrder.groupBy({
            by: ['status'],
            where: { tenantId },
            _count: true,
          }),
          reservations: await owner.inventoryReservation.groupBy({
            by: ['status'],
            where: { tenantId },
            _count: true,
          }),
          stockPositions: await owner.inventoryStock.count({
            where: { tenantId },
          }),
          lots: await owner.productLot.count({ where: { tenantId } }),
          exceptions: await owner.operationalException.groupBy({
            by: ['reasonCode', 'status'],
            where: { tenantId },
            _count: true,
          }),
        };
        const summaryPath = resolve(
          __dirname,
          '../../../../../../outputs/sprint5-review/flow-db-summary.json',
        );
        await mkdir(resolve(summaryPath, '..'), { recursive: true });
        await writeFile(summaryPath, JSON.stringify(summary, null, 2));
      }
      await workerModule?.close();
      await appModule?.close();
      await Promise.all([
        owner?.$disconnect(),
        worker?.$disconnect(),
        app?.$disconnect(),
      ]);
    });
    async function databaseNow() {
      const [row] = await owner.$queryRaw<
        { value: Date }[]
      >`SELECT clock_timestamp() AS value`;
      if (!row) throw new Error('Missing database clock');
      // Keep the committed DB cutoff, but let the application clock catch up.
      // Windows and Docker can differ by a few milliseconds between samples.
      const deadline = performance.now() + 1000;
      while (row.value.getTime() > Date.now()) {
        if (performance.now() >= deadline)
          throw new Error('Database clock is ahead of the application clock');
        await new Promise<void>((resolve) => setTimeout(resolve, 1));
      }
      return row.value;
    }
    async function fixture(stockQty = 4, fixtureTenantId = tenantId) {
      const warehouse = await owner.warehouse.create({
        data: {
          id: randomUUID(),
          code: randomUUID(),
          name: 'Synthetic HN',
          address: 'Synthetic address',
          provinceCode: '01',
          wardCode: '00001',
          latitude: 21,
          longitude: 105,
          dailyCapacity: 1000,
          region: 'NORTH',
          operatingStartMinute: 0,
          operatingEndMinute: 1440,
        },
      });
      for (const id of [manager, staff])
        await owner.platformUserWarehouse.create({
          data: {
            id: randomUUID(),
            platformUserId: id,
            warehouseId: warehouse.id,
          },
        });
      const product = await owner.product.create({
        data: {
          id: randomUUID(),
          tenantId: fixtureTenantId,
          sku: randomUUID(),
          name: 'Synthetic rice',
          weightG: 10,
          lengthCm: 1,
          widthCm: 1,
          heightCm: 1,
          declaredValue: '100000',
        },
      });
      const zone = await owner.warehouseZone.create({
        data: {
          id: randomUUID(),
          warehouseId: warehouse.id,
          code: randomUUID(),
          zoneType: 'STORAGE',
          isActive: true,
        },
      });
      const bin = await owner.binLocation.create({
        data: {
          id: randomUUID(),
          warehouseId: warehouse.id,
          zoneId: zone.id,
          barcode: randomUUID(),
          code: randomUUID(),
          maxWeightG: 100000n,
          maxVolumeM3: '10',
          isActive: true,
        },
      });
      const lot = await owner.productLot.create({
        data: {
          id: randomUUID(),
          tenantId: fixtureTenantId,
          productId: product.id,
          lotCode: randomUUID(),
          firstReceivedAt: new Date('2026-01-01'),
          status: 'SELLABLE',
        },
      });
      const stock = await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId: fixtureTenantId,
          warehouseId: warehouse.id,
          productId: product.id,
          lotId: lot.id,
          binId: bin.id,
          onHandQty: stockQty,
          stockState: 'SELLABLE',
          unitWeightG: 10,
          unitVolumeM3: '0.000001',
        },
      });
      async function order(qty = 2) {
        const created = await owner.order.create({
          data: {
            id: randomUUID(),
            tenantId: fixtureTenantId,
            externalOrderCode: randomUUID(),
            sourceChannel: 'synthetic',
            recipientName: 'Synthetic recipient',
            recipientPhone: '0900000000',
            recipientAddress: 'Synthetic address',
            toProvinceCode: '01',
            toWardCode: '00001',
            declaredValue: '200000',
            codAmount: '200000',
            totalAmount: '200000',
            customerShippingFee: '30000',
            shippingFeePayer: 'RECIPIENT',
            status: 'VALIDATED',
          },
        });
        await owner.orderItem.create({
          data: {
            id: randomUUID(),
            tenantId: fixtureTenantId,
            orderId: created.id,
            productId: product.id,
            qty,
            unitPrice: '100000',
          },
        });
        return created;
      }
      const context = (
        actor: string,
        action: OrcaDatabaseContext['action'],
      ): Extract<OrcaDatabaseContext, { actorScope: 'PLATFORM' }> => ({
        actorScope: 'PLATFORM',
        platformUserId: actor,
        warehouseId: warehouse.id,
        action,
      });
      return { warehouse, product, zone, bin, lot, stock, order, context };
    }
    async function pickedFixture(shared?: Awaited<ReturnType<typeof fixture>>) {
      const f = shared ?? (await fixture(4)),
        order = await f.order(2);
      await allocation.allocate(order.tenantId, order.id);
      const wave = await picking.createWave(
        {
          clientScanId: randomUUID(),
          assigneeId: staff,
          cutoffAt: (await databaseNow()).toISOString(),
        },
        f.context(manager, 'execution.create'),
      );
      if (
        !wave ||
        typeof wave !== 'object' ||
        Array.isArray(wave) ||
        typeof wave['waveId'] !== 'string'
      )
        throw new Error('Wave missing');
      const detail = await picking.lines(
        wave['waveId'],
        f.context(staff, 'execution.read'),
      );
      for (const line of detail.lines)
        await picking.confirm(
          line.id,
          {
            clientScanId: randomUUID(),
            expectedVersion: line.version,
            binScan: line.binCode,
            skuScan: line.sku,
            lotScan: line.lotCode,
            qty: line.remainingQty,
          },
          f.context(staff, 'inventory.update'),
        );
      const parcel = await owner.fulfillmentOrder.findFirstOrThrow({
        where: { parentOrderId: order.id },
      });
      return { ...f, order, parcel, sourceFixture: f };
    }
    async function bookedFixture(
      shared?: {
        inventory: Awaited<ReturnType<typeof fixture>>;
        carrier: Carrier;
        service: CarrierService;
        account: CarrierAccount;
      },
      uncertain?: {
        trackingNumber: string | null;
        contractId: string;
        freightTariffId: string;
      },
    ) {
      const f = await pickedFixture(shared?.inventory);
      const packing = appModule.get(PackingService);
      const detail = await packing.detail(
        f.context(staff, 'packing.read'),
        f.parcel.id,
      );
      const packed = (await packing.pack(
        f.context(staff, 'packing.create'),
        f.parcel.id,
        {
          operationId: randomUUID(),
          expectedVersion: f.parcel.version,
          actualWeightG: 100,
          actualLengthCm: '10',
          actualWidthCm: '8',
          actualHeightCm: '5',
          contents: detail.items.map((i) => ({ itemId: i.id, qty: i.qty })),
          materials: [],
        },
      )) as { id: string };
      const carrier =
        shared?.carrier ??
        (await owner.carrier.create({
          data: { code: randomUUID(), name: 'Synthetic carrier' },
        }));
      const service =
        shared?.service ??
        (await owner.carrierService.create({
          data: {
            carrierId: carrier.id,
            code: 'ROAD',
            name: 'Synthetic road',
            transportMode: 'ROAD',
            volumetricDivisor: 6000,
          },
        }));
      const account =
        shared?.account ??
        (await owner.carrierAccount.create({
          data: {
            warehouseId: f.warehouse.id,
            carrierId: carrier.id,
            environment: 'SANDBOX',
            authType: 'API_TOKEN',
            encryptedCredentials: { synthetic: true },
            maskedPreview: 'synthetic',
            pickupMapping: {},
            status: 'CONNECTED',
            keyVersion: 'synthetic',
          },
        }));
      await owner.standardShipmentStatus.upsert({
        where: { code: 'CREATED' },
        create: { code: 'CREATED', name: 'Created' },
        update: {},
      });
      const shipment = await owner.shipment.create({
        data: {
          tenantId,
          warehouseId: f.warehouse.id,
          fulfillmentOrderId: f.parcel.id,
          packingRecordId: packed.id,
          carrierId: carrier.id,
          serviceId: service.id,
          carrierAccountId: account.id,
          trackingNumber: uncertain
            ? uncertain.trackingNumber
            : `GHN-${randomUUID().replaceAll('-', '').slice(0, 20)}`,
          chargeableWeightG: 100,
          shippingFee: '10000',
          status: uncertain ? 'LABEL_VERIFYING' : 'LABEL_CREATED',
          bookingState: uncertain ? 'UNKNOWN' : 'CONFIRMED',
          bookingRef: randomUUID(),
          codAmountVnd: '200000',
          ...(uncertain
            ? {
                sellerFreightSnapshotVnd: '10000',
                purchaseExpectedFeeVnd: '10000',
              }
            : {}),
          ratingSnapshot: { synthetic: true },
          dispatchSnapshot: {
            version: 1,
            packingVersion: 1,
            contractId: uncertain?.contractId ?? randomUUID(),
            freightTariffId: uncertain?.freightTariffId ?? randomUUID(),
            freightLineId: randomUUID(),
            sellerFeeVnd: '10000',
            codVnd: '200000',
            declaredValueVnd: '200000',
            environment: 'SANDBOX',
            ruleId: null,
            ruleVersion: null,
            candidates: [
              {
                accountId: account.id,
                carrierId: carrier.id,
                carrierCode: 'GHN',
                serviceId: service.id,
                serviceCode: 'ROAD',
                purchaseVnd: '10000',
                rateCardId: randomUUID(),
                rateCardVersion: 1,
                chargeableWeightG: 100,
              },
            ],
          },
        },
      });
      await owner.fulfillmentOrder.update({
        where: { id: f.parcel.id },
        data: { status: uncertain ? 'LABEL_VERIFYING' : 'LABEL_CREATED' },
      });
      return { ...f, shipment, account, packing, carrier, service };
    }
    it('dispatches a newly picked and packed order under an ACCEPTED standard contract without Admin confirmation', async () => {
      const previous = await owner.tenant.findUniqueOrThrow({
        where: { id: tenantId },
      });
      const source = await owner.sellerContract.findUniqueOrThrow({
        where: { id: previous.currentContractId ?? '' },
      });
      const seller = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'Synthetic dispatch regression seller',
          slug: randomUUID(),
        },
      });
      const dispatchTenantId = seller.id;
      const dispatchSellerOwner = randomUUID();
      await owner.user.create({
        data: {
          id: dispatchSellerOwner,
          tenantId: dispatchTenantId,
          email: `${dispatchSellerOwner}@example.test`,
          passwordHash: 'synthetic-only',
          fullName: 'Synthetic dispatch Owner',
          emailVerifiedAt: new Date(),
        },
      });
      const ownerRole = await owner.role.findUniqueOrThrow({
        where: { code: 'SELLER_OWNER' },
      });
      await owner.userRole.create({
        data: {
          userId: dispatchSellerOwner,
          tenantId: dispatchTenantId,
          roleId: ownerRole.id,
        },
      });
      const standard = await owner.sellerContract.create({
        data: {
          ...source,
          tenantId: dispatchTenantId,
          id: randomUUID(),
          contractKind: 'STANDARD',
          status: 'ACCEPTED',
          acceptedByUserId: dispatchSellerOwner,
          acceptedAt: new Date(),
          confirmedByPlatformUserId: null,
          confirmedAt: null,
          signedEvidenceKey: null,
          asnWarehouseSelection: Prisma.DbNull,
        },
      });
      const redisUrl = process.env['ALLOCATION_TEST_REDIS_URL'];
      if (!redisUrl) throw new Error('Disposable Redis is required.');
      const connection = parseRedisConnection(redisUrl);
      if (!['127.0.0.1', 'localhost'].includes(connection.host))
        throw new Error('Disposable Redis must use loopback.');
      const cache = new RatingCache(new ConfigService({ REDIS_URL: redisUrl }));
      let breaker: RedisCarrierBreaker | undefined;
      let queue: Queue<DispatchJobData> | undefined;
      let producer: DispatchRelayQueue | undefined;
      let redisGate: ReturnType<typeof createServer> | undefined;
      try {
        await owner.tenant.update({
          where: { id: dispatchTenantId },
          data: { currentContractId: standard.id, serviceStatus: 'ACTIVE' },
        });
        const inventory = await fixture(4, dispatchTenantId);
        const packing = appModule.get(PackingService);
        const unquotableWeightG = 200;
        async function packForDispatch(actualWeightG: number) {
          const f = await pickedFixture(inventory);
          const detail = await packing.detail(
            f.context(staff, 'packing.read'),
            f.parcel.id,
          );
          const packed = (await packing.pack(
            f.context(staff, 'packing.create'),
            f.parcel.id,
            {
              operationId: randomUUID(),
              expectedVersion: f.parcel.version,
              actualWeightG,
              actualLengthCm: '10',
              actualWidthCm: '8',
              actualHeightCm: '5',
              contents: detail.items.map((i) => ({ itemId: i.id, qty: i.qty })),
              materials: [],
            },
          )) as { id: string };
          const event = await owner.outboxEvent.findFirstOrThrow({
            where: {
              tenantId: dispatchTenantId,
              aggregateId: packed.id,
              type: 'package.packed',
            },
          });
          return { f, packed, event };
        }
        const unquotable = await packForDispatch(unquotableWeightG);
        const { f, packed, event } = await packForDispatch(100);
        // Both PostgreSQL timestamps round to the same JavaScript millisecond.
        await owner.$executeRaw`
          UPDATE outbox_events
          SET created_at = date_trunc('milliseconds', now()) - interval '1 second'
            + CASE WHEN id=${unquotable.event.id}::uuid THEN interval '123 microseconds'
                   ELSE interval '789 microseconds' END
          WHERE id IN (${unquotable.event.id}::uuid, ${event.id}::uuid)`;
        const job = {
          tenantId: dispatchTenantId,
          packageId: packed.id,
          eventId: event.id,
        };
        const repository = new DispatchRepository(worker);

        // This is the production query that previously rejected STANDARD/ACCEPTED.
        expect((await repository.loadPacked(job)).contract.id).toBe(
          standard.id,
        );
        await expect(
          repository.loadPacked({ ...job, tenantId: randomUUID() }),
        ).rejects.toMatchObject({ code: 'DISPATCH.PACKED_EVIDENCE_REQUIRED' });

        const customAccepted = await owner.sellerContract.create({
          data: {
            ...source,
            tenantId: dispatchTenantId,
            id: randomUUID(),
            status: 'ACCEPTED',
            acceptedByUserId: dispatchSellerOwner,
            acceptedAt: new Date(),
            asnWarehouseSelection: Prisma.DbNull,
          },
        });
        await owner.tenant.update({
          where: { id: dispatchTenantId },
          data: { currentContractId: customAccepted.id },
        });
        await expect(repository.loadPacked(job)).rejects.toMatchObject({
          code: 'DISPATCH.CONTRACT_REQUIRED',
        });
        expect(
          await owner.shipment.count({ where: { packingRecordId: packed.id } }),
        ).toBe(0);
        await owner.tenant.update({
          where: { id: dispatchTenantId },
          data: { currentContractId: standard.id },
        });

        const carrier = await owner.carrier.upsert({
          where: { code: 'GHN' },
          create: { code: 'GHN', name: 'Synthetic GHN' },
          update: {},
        });
        const service = await owner.carrierService.create({
          data: {
            carrierId: carrier.id,
            code: `QA-${randomUUID()}`,
            name: 'Synthetic standard',
            transportMode: 'ROAD',
            volumetricDivisor: 6000,
          },
        });
        const config = new ConfigService({
          DISPATCH_ENABLED: 'true',
          CARRIER_ENVIRONMENT: 'SANDBOX',
          CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
          CREDENTIAL_ENCRYPTION_KEY_VERSION: 'test',
          DISPATCH_DEFAULT_SERVICE_ID: service.id,
          DISPATCH_SERVICE_MAPPING_JSON: JSON.stringify({ [service.id]: '2' }),
          DISPATCH_ADDRESS_MAPPING_JSON: JSON.stringify({
            '01:00001': {
              newAddress: true,
              provinceName: 'Synthetic province',
              wardName: 'Synthetic ward',
            },
          }),
          REDIS_URL: redisUrl,
        });
        const crypto = new CredentialCrypto(config);
        const account = await owner.carrierAccount.create({
          data: {
            warehouseId: f.warehouse.id,
            carrierId: carrier.id,
            environment: 'SANDBOX',
            status: 'CONNECTED',
            authType: 'API_TOKEN',
            encryptedCredentials: {
              ...crypto.encrypt({ apiToken: 'synthetic-only', shopId: '1' }),
            },
            keyVersion: 'test',
            maskedPreview: 'synthetic',
            pickupMapping: { shop_id: '1' },
          },
        });
        await owner.warehouse.update({
          where: { id: f.warehouse.id },
          data: { contactName: 'Synthetic sender', contactPhone: '0900000001' },
        });
        const zone = await owner.carrierZone.upsert({
          where: {
            carrierId_fromProvince_toProvince: {
              carrierId: carrier.id,
              fromProvince: '01',
              toProvince: '01',
            },
          },
          create: {
            carrierId: carrier.id,
            fromProvince: '01',
            toProvince: '01',
            zone: `TEST-${service.id}`,
            etaDays: 2,
          },
          update: {},
        });
        const rate = await owner.carrierRateCard.create({
          data: {
            groupId: randomUUID(),
            carrierId: carrier.id,
            serviceId: service.id,
            zone: zone.zone,
            status: 'DRAFT',
            baseWeightG: 1000,
            basePrice: '10000',
            stepWeightG: 500,
            stepPrice: '0',
            effectiveAt: new Date('2026-01-01'),
            roundingPolicy: {
              version: 1,
              divisor: 6000,
              roundingGram: 500,
              returnFeeVnd: '0',
              declaredValuePpm: 0,
            },
          },
        });
        await owner.carrierRateCard.update({
          where: { id: rate.id },
          data: { status: 'PUBLISHED' },
        });
        breaker = new RedisCarrierBreaker(config);
        const trackingNumber = `QA-${randomUUID().replaceAll('-', '').slice(0, 20)}`;
        const create = jest.fn(
          async (
            _account: CarrierBookingAccount,
            parcel: PackedCarrierParcel,
          ) => ({
            trackingNumber,
            reference: parcel.reference,
          }),
        );
        const labelBytes = Buffer.from('%PDF-1.4 synthetic test label');
        const storedLabels = new Map<string, Uint8Array>();
        const dispatchDirectory = new DispatchCarrierDirectory(
          worker,
          crypto,
          new CarrierEndpointResolver(worker),
          config,
        );
        const quote: CarrierRateQuoteService['quote'] = async (
          _context,
          _accountId,
          { weightG },
        ) => {
          const isDeliverable = weightG !== unquotableWeightG;
          return {
            quotedPriceVnd: isDeliverable ? 35000 : null,
            deliveryDays: 2,
            isDeliverable,
            feeBreakdown: {},
          };
        };
        const bookingClient: CarrierBookingClient = {
          create,
          label: async () => labelBytes,
          resolve: async () => ({ kind: 'UNRESOLVED', reason: 'TEST_ONLY' }),
          lookup: async () => {
            throw new Error('Unexpected lookup');
          },
          cancel: async () => {
            throw new Error('Unexpected cancellation');
          },
          track: async () => {
            throw new Error('Unexpected tracking');
          },
        };
        const dispatch = new DispatchService(
          repository,
          config,
          dispatchDirectory,
          new CarrierPricingService(
            config,
            dispatchDirectory,
            { quote } as CarrierRateQuoteService,
            new DispatchRuleReader(worker),
            new RuleEngine(),
          ),
          breaker,
          bookingClient,
          {
            put: async (key: string, value: Uint8Array) => {
              storedLabels.set(key, value);
            },
            get: async (key: string) =>
              storedLabels.get(key) ?? new Uint8Array(),
          },
        );

        queue = new Queue<DispatchJobData>(SHIPMENT_LABEL_QUEUE, {
          connection,
          prefix: `qa-dispatch-${randomUUID()}`,
        });
        let redisAvailable = false;
        const gate = createServer((client) => {
          if (!redisAvailable) {
            client.destroy();
            return;
          }
          const upstream = createConnection({
            host: connection.host,
            port: connection.port,
          });
          client.on('error', () => upstream.destroy());
          upstream.on('error', () => client.destroy());
          client.on('close', () => upstream.destroy());
          upstream.on('close', () => client.destroy());
          client.pipe(upstream).pipe(client);
        });
        redisGate = gate;
        await new Promise<void>((resolve, reject) => {
          gate.once('error', reject);
          gate.listen(0, '127.0.0.1', resolve);
        });
        const endpoint = gate.address();
        if (!endpoint || typeof endpoint === 'string')
          throw new Error('Missing disposable Redis gate address');
        const producerUrl = new URL(redisUrl);
        producerUrl.hostname = endpoint.address;
        producerUrl.port = String(endpoint.port);
        producer = new DispatchRelayQueue(
          new ConfigService({ REDIS_URL: producerUrl.toString() }),
          queue,
        );
        const producerConnection = producer.getBackend().connection;
        const relay = new DispatchRelay(
          repository,
          dispatch,
          config,
          producer,
          new OrderCancellationService(
            worker,
            workerModule.get(InventoryFacade),
            dispatchDirectory,
            bookingClient,
          ),
        );
        await databaseNow();
        expect((await repository.pendingEvents(2)).map(({ id }) => id)).toEqual(
          [unquotable.event.id, event.id],
        );

        await relay.tick();

        expect(await queue.getWaiting()).toHaveLength(0);
        expect(create).not.toHaveBeenCalled();
        const waitingForRedis = await owner.outboxEvent.findUniqueOrThrow({
          where: { id: event.id },
        });
        expect(waitingForRedis).toMatchObject({
          status: 'PENDING',
          attempts: 1,
          lastError: 'DISPATCH.RELAY_FAILURE',
        });
        const deferred = await owner.outboxEvent.findUniqueOrThrow({
          where: { id: unquotable.event.id },
        });
        expect(deferred).toMatchObject({
          status: 'PENDING',
          attempts: 1,
          lastError: 'DISPATCH.NO_API_QUOTE',
        });
        expect(
          deferred.availableAt.getTime() - deferred.updatedAt.getTime(),
        ).toBe(5000);
        expect(
          await owner.shipment.count({
            where: { packingRecordId: unquotable.packed.id },
          }),
        ).toBe(0);
        expect(deferred.createdAt.getTime()).toBe(
          waitingForRedis.createdAt.getTime(),
        );
        // Keep the earlier cursor row ineligible without changing the target's
        // persisted backoff. The target becomes eligible on its own.
        await owner.outboxEvent.update({
          where: { id: unquotable.event.id },
          data: {
            availableAt: new Date(deferred.availableAt.getTime() + 60000),
          },
        });

        redisAvailable = true;
        await RedisConnection.waitUntilReady(await producerConnection.client);
        // Scheduled timestamps have sub-millisecond precision in PostgreSQL.
        await delay(
          Math.max(0, waitingForRedis.availableAt.getTime() - Date.now() + 1),
        );
        const resumeAt = await databaseNow();
        const afterDeferred = await repository.pendingEvents(1, {
          createdThrough: resumeAt,
          afterId: unquotable.event.id,
        });
        expect(afterDeferred.map(({ id }) => id)).toEqual([event.id]);
        await relay.tick();
        expect(
          await owner.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
          }),
        ).toMatchObject({ status: 'PUBLISHED' });
        const queued = await queue.getWaiting();
        expect(queued.map(({ data }) => data)).toEqual([job]);
        const [queuedJob] = queued;
        if (!queuedJob)
          throw new Error('Dispatch relay did not enqueue the parcel');

        const processor = new DispatchProcessor(dispatch, config);
        await processor.process(queuedJob);
        await processor.process(queuedJob);

        const shipment = await owner.shipment.findFirstOrThrow({
          where: { packingRecordId: packed.id },
        });
        expect(shipment).toMatchObject({
          active: true,
          direction: 'OUTBOUND',
          bookingState: 'CONFIRMED',
          trackingNumber,
          carrierAccountId: account.id,
        });
        expect(shipment.codAmountVnd?.toFixed(0)).toBe('230000');
        expect(shipment.labelUrl).toBe(
          `shipment-labels/${dispatchTenantId}/${shipment.id}.pdf`,
        );
        expect(storedLabels.get(shipment.labelUrl ?? '')).toEqual(labelBytes);
        expect(create).toHaveBeenCalledTimes(1);
        expect(create).toHaveBeenCalledWith(
          expect.objectContaining({ environment: 'SANDBOX' }),
          expect.objectContaining({
            status: 'PACKED',
            contentsVerified: true,
            weightG: 100,
            codVnd: '230000',
          }),
        );
        expect(
          await owner.shipment.count({ where: { packingRecordId: packed.id } }),
        ).toBe(1);
        expect(
          await owner.outboxEvent.findUniqueOrThrow({
            where: { id: event.id },
          }),
        ).toMatchObject({ status: 'PUBLISHED' });
        expect(
          await owner.fulfillmentOrder.findUniqueOrThrow({
            where: { id: f.parcel.id },
          }),
        ).toMatchObject({ status: 'LABEL_CREATED' });
        const options = await packing.handoverOptions(
          f.context(staff, 'handover.read'),
        );
        expect(options.shipments).toEqual([
          expect.objectContaining({
            id: shipment.id,
            trackingNumber,
          }),
        ]);
        expect(
          await owner.sellerContract.findUniqueOrThrow({
            where: { id: standard.id },
          }),
        ).toMatchObject({
          status: 'ACCEPTED',
          confirmedByPlatformUserId: null,
        });
      } finally {
        try {
          await Promise.all([
            producer?.close(),
            queue?.close(),
            breaker?.onModuleDestroy(),
          ]);
        } finally {
          cache.onModuleDestroy();
          if (redisGate?.listening) {
            const gate = redisGate;
            await new Promise<void>((resolve, reject) =>
              gate.close((error) => (error ? reject(error) : resolve())),
            );
          }
        }
      }
    });
    async function handoverPhoto(
      packing: PackingService,
      context: OrcaDatabaseContext,
      id: string,
    ) {
      const signed = await packing.presignEvidence(context, id, {
        contentType: 'image/png',
        fileSizeBytes: 68,
        sha256: 'a'.repeat(64),
      });
      return signed.evidenceKey;
    }
    it('QA records photo evidence without a carrier receipt and preserves exact signed retries', async () => {
      const f = await bookedFixture();
      const manifest = (await f.packing.manifest(
        f.context(manager, 'handover.create'),
        { operationId: randomUUID(), shipmentIds: [f.shipment.id] },
      )) as { id: string };
      const evidenceKey = await handoverPhoto(
        f.packing,
        f.context(staff, 'handover.update'),
        manifest.id,
      );
      const input = {
        operationId: randomUUID(),
        confirmedParcelCount: 1,
        carrierSignerName: 'Synthetic QA carrier representative',
        evidenceKey,
      };
      await expect(
        f.packing.sign(f.context(staff, 'handover.update'), manifest.id, {
          ...input,
          evidenceKey: 'QA-invented-reference',
        }),
      ).rejects.toMatchObject({ code: 'PACK.INVALID_EVIDENCE' });
      expect(
        await owner.manifest.findUniqueOrThrow({ where: { id: manifest.id } }),
      ).toMatchObject({ status: 'DRAFT', evidenceKey: null });
      await expect(
        f.packing.sign(f.context(staff, 'handover.update'), manifest.id, input),
      ).resolves.toMatchObject({ status: 'SIGNED' });
      await expect(
        f.packing.sign(f.context(staff, 'handover.update'), manifest.id, input),
      ).resolves.toMatchObject({ status: 'SIGNED' });
      await expect(
        f.packing.sign(f.context(staff, 'handover.update'), manifest.id, {
          ...input,
          carrierAckRef: 'changed',
        }),
      ).rejects.toMatchObject({ code: 'PACK.IDEMPOTENCY_CONFLICT' });
      const saved = await owner.manifest.findUniqueOrThrow({
        where: { id: manifest.id },
      });
      expect(saved).toMatchObject({
        status: 'SIGNED',
        carrierAckRef: null,
        carrierSignerName: input.carrierSignerName,
        evidenceKey,
      });
      const printOptions = await f.packing.handoverOptions(
        f.context(staff, 'handover.read'),
      );
      expect(
        printOptions.manifests.find((m) => m.id === manifest.id),
      ).toMatchObject({
        carrierSignerName: input.carrierSignerName,
        signedAt: saved.signedAt,
        hasHandoverPhoto: true,
      });
      expect(saved.manifestCode).toMatch(/^BG-\d{8}-[A-F0-9]{12}$/);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: f.parcel.id, type: 'parcel.handed_over' },
        }),
      ).toBe(1);
      expect(
        await owner.shipment.findUniqueOrThrow({
          where: { id: f.shipment.id },
        }),
      ).toMatchObject({ pickedUpAt: null });
      await expect(
        f.packing.downloadEvidence(
          f.context(manager, 'handover.read'),
          manifest.id,
        ),
      ).resolves.toMatchObject({ expiresInSeconds: 60 });
      await expect(
        f.packing.presignEvidence(
          f.context(staff, 'handover.update'),
          manifest.id,
          {
            contentType: 'image/png',
            fileSizeBytes: 68,
            sha256: 'a'.repeat(64),
          },
        ),
      ).rejects.toMatchObject({ code: 'PACK.MANIFEST_CHANGED' });
      await expect(
        f.packing.removeDraftShipment(
          f.context(manager, 'handover.create'),
          manifest.id,
          { operationId: randomUUID(), shipmentId: f.shipment.id },
        ),
      ).rejects.toMatchObject({ code: 'PACK.MANIFEST_CHANGED' });
    });
    it('projects ready handover references only for assigned warehouse shipments', async () => {
      const f = await bookedFixture();
      const outside = await bookedFixture();
      const context = f.context(staff, 'handover.read');
      const legacy = await f.packing.handoverOptions(context);
      expect(legacy.shipments).toEqual([
        {
          id: f.shipment.id,
          trackingNumber: f.shipment.trackingNumber,
          fulfillmentOrderId: f.parcel.id,
          carrierAccountId: f.account.id,
        },
      ]);
      const enhanced = await f.packing.handoverOptions(
        context,
        undefined,
        undefined,
        true,
      );
      expect(enhanced.shipments).toEqual([
        {
          ...legacy.shipments[0],
          carrierName: f.carrier.name,
          accountEnvironment: f.account.environment,
          orderCode: f.order.externalOrderCode,
          sequenceNo: f.parcel.sequenceNo,
        },
      ]);
      await expect(
        app.withOrcaActor(
          context,
          (tx) =>
            tx.$queryRaw`SELECT "shipmentId" FROM public.orca_handover_display(ARRAY[${outside.shipment.id}::uuid])`,
        ),
      ).resolves.toEqual([]);
      await expect(
        app.withOrcaActor(
          f.context(staff, 'packing.read'),
          (tx) =>
            tx.$queryRaw`SELECT "shipmentId" FROM public.orca_handover_display(ARRAY[${f.shipment.id}::uuid])`,
        ),
      ).resolves.toEqual([]);
    });

    it('QA removes an unhanded parcel from a draft and rejects old membership evidence', async () => {
      const f = await bookedFixture();
      const manifest = (await f.packing.manifest(
        f.context(manager, 'handover.create'),
        { operationId: randomUUID(), shipmentIds: [f.shipment.id] },
      )) as { id: string };
      const oldPhoto = await handoverPhoto(
        f.packing,
        f.context(staff, 'handover.update'),
        manifest.id,
      );
      const remove = { operationId: randomUUID(), shipmentId: f.shipment.id };
      await expect(
        f.packing.removeDraftShipment(
          f.context(manager, 'handover.create'),
          manifest.id,
          remove,
        ),
      ).resolves.toMatchObject({ status: 'DRAFT' });
      await expect(
        f.packing.removeDraftShipment(
          f.context(manager, 'handover.create'),
          manifest.id,
          remove,
        ),
      ).resolves.toMatchObject({ status: 'DRAFT' });
      expect(
        await owner.manifest.findUniqueOrThrow({ where: { id: manifest.id } }),
      ).toMatchObject({ status: 'DRAFT', parcelCount: 0 });
      const options = await f.packing.handoverOptions(
        f.context(staff, 'handover.read'),
      );
      expect(options.shipments.map((s) => s.id)).toContain(f.shipment.id);
      expect(options.manifests.map((m) => m.id)).not.toContain(manifest.id);
      await expect(
        f.packing.confirmEvidence(
          f.context(staff, 'handover.update'),
          manifest.id,
          oldPhoto,
        ),
      ).rejects.toMatchObject({ code: 'PACK.INVALID_EVIDENCE' });
      const outside = await fixture();
      await expect(
        f.packing.downloadEvidence(
          outside.context(staff, 'handover.read'),
          manifest.id,
        ),
      ).rejects.toMatchObject({ code: 'PACK.NOT_FOUND' });
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: f.parcel.id, type: 'parcel.handed_over' },
        }),
      ).toBe(0);
    });
    it('QA replays concurrent handover even when the other request signs during photo verification', async () => {
      const f = await bookedFixture();
      const manifest = (await f.packing.manifest(
        f.context(manager, 'handover.create'),
        { operationId: randomUUID(), shipmentIds: [f.shipment.id] },
      )) as { id: string };
      const input = {
        operationId: randomUUID(),
        confirmedParcelCount: 1,
        carrierSignerName: 'Synthetic QA representative',
        evidenceKey: await handoverPhoto(
          f.packing,
          f.context(staff, 'handover.update'),
          manifest.id,
        ),
      };
      let release: () => void = () => undefined;
      let started: () => void = () => undefined;
      const verifying = new Promise<void>((resolve) => {
        started = resolve;
      });
      const blocked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const spy = jest
        .spyOn(appModule.get(EvidenceStorage), 'verify')
        .mockImplementationOnce(async () => {
          started();
          await blocked;
        });
      const slow = f.packing.sign(
        f.context(staff, 'handover.update'),
        manifest.id,
        input,
      );
      try {
        await verifying;
        const first = await f.packing.sign(
          f.context(staff, 'handover.update'),
          manifest.id,
          input,
        );
        release();
        await expect(slow).resolves.toEqual(first);
        expect(
          await owner.outboxEvent.count({
            where: { aggregateId: f.parcel.id, type: 'parcel.handed_over' },
          }),
        ).toBe(1);
      } finally {
        release();
        await slow.catch(() => undefined);
        spy.mockRestore();
      }
    });
    function cancellationWorker() {
      const service = new OrderCancellationService(
        worker,
        workerModule.get(InventoryFacade),
        {} as DispatchCarrierDirectory,
        {} as CarrierBookingClient,
      );
      return {
        sweep: async () => {
          const jobs = await worker.withSystemJobContext(
            'cancellation_relay',
            'outbox.read',
            (tx) =>
              tx.$queryRaw<
                { order_id: string; tenant_id: string; lease_token: string }[]
              >`SELECT * FROM public.orca_claim_cancellations()`,
          );
          for (const job of jobs) await service.process(job);
        },
      };
    }
    const sellerContext = (
      action:
        | 'orders.update'
        | 'order_cancel.read'
        | 'order_cancel.create'
        | 'order_policy.read'
        | 'order_policy.update',
    ) => ({
      actorScope: 'TENANT' as const,
      sellerUserId: sellerOwner,
      tenantId,
      action,
    });

    async function assertBackorderWakeup(waiting: { id: string }) {
      const targets = await worker.withSystemJobContext(
        'allocation_relay',
        'outbox.read',
        (tx) =>
          tx.$queryRaw<
            { id: string; order_id: string }[]
          >`SELECT * FROM public.orca_allocation_events()`,
      );
      const target = targets.find((t) => t.order_id === waiting.id);
      expect(target).toBeDefined();
      if (!target) throw new Error('Missing durable replenishment wakeup');
      const redisUrl = process.env['ALLOCATION_TEST_REDIS_URL'];
      if (process.env['ORCA_DISPOSABLE_DB'] !== '1' || !redisUrl)
        throw new Error('Disposable Redis is required.');
      const endpoint = new URL(redisUrl);
      if (
        endpoint.protocol !== 'redis:' ||
        !['127.0.0.1', 'localhost'].includes(endpoint.hostname)
      )
        throw new Error('Disposable Redis must use loopback.');
      const connection = {
        host: endpoint.hostname,
        port: Number(endpoint.port),
      };
      const name = 'qa-replenish-' + randomUUID();
      const queue = new Queue<{ tenantId: string; orderId: string }>(name, {
        connection,
      });
      const waves = new Queue<{ requestId: string }>(name + '-waves', {
        connection,
      });
      const events = new QueueEvents(name, { connection });
      const consumer = new Worker<{ tenantId: string; orderId: string }>(
        name,
        (job) => allocation.allocate(job.data.tenantId, job.data.orderId),
        { connection },
      );
      try {
        await events.waitUntilReady();
        const relay = new AllocationRelay(
          worker,
          queue,
          waves,
          workerWaves,
          new ConfigService({ BACKORDER_MAX_DAYS: '7' }),
        );
        await relay.relay();
        const job = await queue.getJob(target.id + '-' + waiting.id);
        if (!job) throw new Error('Replenishment was not enqueued');
        await job.waitUntilFinished(events, 15000);
        await relay.relay();
        expect(
          await owner.order.findUniqueOrThrow({ where: { id: waiting.id } }),
        ).toMatchObject({ status: 'ALLOCATED', holdReason: null });
        expect(
          await owner.fulfillmentOrder.count({
            where: { parentOrderId: waiting.id },
          }),
        ).toBe(1);
      } finally {
        await consumer.close();
        await events.close();
        await queue.close();
        await waves.close();
      }
    }
    it('QA requeues waiting orders when unpicked cancellation releases eligible stock', async () => {
      const f = await fixture(2),
        first = await f.order(2),
        waiting = await f.order(2);
      await allocation.allocate(tenantId, first.id);
      await allocation.allocate(tenantId, waiting.id);
      expect(
        await owner.order.findUniqueOrThrow({ where: { id: waiting.id } }),
      ).toMatchObject({ status: 'BACKORDER' });
      const current = await owner.order.findUniqueOrThrow({
        where: { id: first.id },
      });
      await new OrderCancellationService(
        app,
        appModule.get(InventoryFacade),
        {} as DispatchCarrierDirectory,
        {} as CarrierBookingClient,
      ).request(sellerContext('order_cancel.create'), first.id, {
        operationId: randomUUID(),
        expectedVersion: current.version,
        reason: 'QA release stock',
      });
      await cancellationWorker().sweep();
      await assertBackorderWakeup(waiting);
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        }),
      ).toMatchObject({ onHandQty: 2, reservedQty: 2 });
    });
    it('QA requeues waiting orders only after physical cancellation putback', async () => {
      const f = await pickedFixture(await fixture(2));
      const waiting = await f.sourceFixture.order(2);
      await allocation.allocate(tenantId, waiting.id);
      const current = await owner.order.findUniqueOrThrow({
        where: { id: f.order.id },
      });
      await new OrderCancellationService(
        app,
        appModule.get(InventoryFacade),
        {} as DispatchCarrierDirectory,
        {} as CarrierBookingClient,
      ).request(sellerContext('order_cancel.create'), f.order.id, {
        operationId: randomUUID(),
        expectedVersion: current.version,
        reason: 'QA physical putback',
      });
      await cancellationWorker().sweep();
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        }),
      ).toMatchObject({ onHandQty: 0, reservedQty: 0 });
      const task = await owner.putawayTask.findFirstOrThrow({
        where: { sourceStockId: f.stock.id, taskKind: 'PUTBACK' },
      });
      await appModule
        .get(CancellationPutbackService)
        .confirm(f.context(staff, 'inventory.update'), task.id, {
          operationId: randomUUID(),
          expectedVersion: task.version,
          binCode: f.bin.code,
          sku: f.product.sku,
          lotCode: f.lot.lotCode,
          qty: 2,
        });
      await assertBackorderWakeup(waiting);
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        }),
      ).toMatchObject({ onHandQty: 2, reservedQty: 2 });
    });
    it('Sprint6 cancellation uses the routed simulator reference and leaves other draft manifest orders handover-ready', async () => {
      const first = await bookedFixture();
      const second = await bookedFixture({
        inventory: first.sourceFixture,
        carrier: first.carrier,
        service: first.service,
        account: first.account,
      });
      const manifest = (await first.packing.manifest(
        first.context(manager, 'handover.create'),
        {
          operationId: randomUUID(),
          shipmentIds: [first.shipment.id, second.shipment.id],
        },
      )) as { id: string };
      const http = {
        request: jest.fn(async (input: { method: string }) =>
          input.method === 'GET'
            ? {
                status: 200,
                data: {
                  found: true,
                  shipment: {
                    packageRef: first.shipment.bookingRef,
                    waybill: first.shipment.trackingNumber,
                  },
                },
              }
            : {
                status: 200,
                data: {
                  packageRef: first.shipment.bookingRef,
                  waybill: first.shipment.trackingNumber,
                  status: 'CANCELLED',
                },
              },
        ),
      };
      const config = {
        get: (key: string) =>
          (
            ({
              DISPATCH_CARRIER_TRANSPORT: 'MOCK3PL',
              DISPATCH_MOCK3PL_URL: 'http://synthetic.invalid',
              DISPATCH_MOCK3PL_TOKEN: 'test-only',
              DISPATCH_MOCK3PL_SCENARIO: 'cancellation',
            }) as Record<string, string>
          )[key],
      } as unknown as ConfigService;
      const adapter = new RoutingCarrierBookingClient(
        new RealCarrierBookingClient(
          http as CarrierBookingHttpClient,
          new ConfigService(),
        ),
        new Mock3plCarrierBookingClient(
          http as CarrierBookingHttpClient,
          config,
        ),
        config,
      );
      const directory = {
        resolve: jest.fn().mockResolvedValue({
          carrier: 'GHN',
          environment: 'SANDBOX',
          baseUrl: 'http://synthetic.invalid',
          apiToken: 'synthetic',
        }),
      } as unknown as DispatchCarrierDirectory;
      const request = new OrderCancellationService(
        app,
        appModule.get(InventoryFacade),
        directory,
        adapter,
      );
      const current = await owner.order.findUniqueOrThrow({
        where: { id: first.order.id },
      });
      await request.request(
        sellerContext('order_cancel.create'),
        first.order.id,
        {
          operationId: randomUUID(),
          expectedVersion: current.version,
          reason: 'Cancel only the first order',
        },
      );
      await expect(
        app.withOrcaContext(
          first.context(staff, 'handover.update'),
          (tx) =>
            tx.$executeRaw`SELECT public.orca_detach_cancellation_manifests(${first.order.id}::uuid,${randomUUID()}::uuid)`,
        ),
      ).rejects.toThrow();
      await new OrderCancellationService(
        worker,
        workerModule.get(InventoryFacade),
        directory,
        adapter,
      ).sweep();
      expect(
        await request.status(
          sellerContext('order_cancel.read'),
          first.order.id,
        ),
      ).toMatchObject({ status: 'CANCELLED' });
      expect(http.request).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'POST',
          data: expect.objectContaining({
            packageRef: first.shipment.bookingRef,
          }),
        }),
      );
      expect(
        await owner.manifest.findUniqueOrThrow({ where: { id: manifest.id } }),
      ).toMatchObject({ parcelCount: 1, status: 'DRAFT' });
      expect(
        await owner.manifestShipment.findMany({
          where: { manifestId: manifest.id },
          select: { shipmentId: true },
        }),
      ).toEqual([{ shipmentId: second.shipment.id }]);
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: first.stock.id },
        }),
      ).toMatchObject({ onHandQty: 0 });
      await expect(
        first.packing.sign(
          first.context(staff, 'handover.update'),
          manifest.id,
          {
            confirmedParcelCount: 1,
            operationId: randomUUID(),
            carrierSignerName: 'Driver',
            carrierAckRef: 'Remaining parcel',
            evidenceKey: await handoverPhoto(
              first.packing,
              first.context(staff, 'handover.update'),
              manifest.id,
            ),
          },
        ),
      ).resolves.toMatchObject({ status: 'SIGNED' });
      await expect(
        owner.manifestShipment.deleteMany({
          where: { manifestId: manifest.id },
        }),
      ).rejects.toThrow();
    });
    it('Sprint6 Ops cancellation candidates require every live warehouse assignment and hide financial fields', async () => {
      const first = await fixture(4),
        second = await fixture(0),
        order = await first.order(1);
      await allocation.allocate(tenantId, order.id);
      await owner.fulfillmentOrder.create({
        data: {
          tenantId,
          parentOrderId: order.id,
          warehouseId: second.warehouse.id,
          sequenceNo: 2,
          codAmount: '0',
          chargeableWeightG: 1,
        },
      });
      const ops = await owner.platformUser.create({
        data: {
          email: `${randomUUID()}@example.test`,
          passwordHash: 'synthetic-only',
          fullName: 'Synthetic Ops',
        },
      });
      const role = await owner.role.findUniqueOrThrow({
        where: { code: 'OPS_DISPATCHER' },
      });
      await owner.platformUserRole.create({
        data: { platformUserId: ops.id, roleId: role.id },
      });
      const context = {
        actorScope: 'PLATFORM' as const,
        platformUserId: ops.id,
        action: 'order_cancel.read' as const,
      };
      const service = new OrderCancellationService(
        app,
        appModule.get(InventoryFacade),
        {} as DispatchCarrierDirectory,
        {} as CarrierBookingClient,
      );
      const search = { search: order.externalOrderCode };
      expect((await service.candidates(context, search)).items).toEqual([]);
      await owner.platformUserWarehouse.create({
        data: { platformUserId: ops.id, warehouseId: first.warehouse.id },
      });
      expect((await service.candidates(context, search)).items).toEqual([]);
      const assignment = await owner.platformUserWarehouse.create({
        data: { platformUserId: ops.id, warehouseId: second.warehouse.id },
      });
      const page = await service.candidates(context, search);
      expect(page.items).toHaveLength(1);
      expect(Object.keys(page.items[0] ?? {}).sort()).toEqual([
        'holdReason',
        'id',
        'orderCode',
        'sellerName',
        'status',
        'version',
        'warehouses',
      ]);
      await expect(
        service.candidates(sellerContext('order_cancel.read'), search),
      ).rejects.toThrow();
      const httpModule = await Test.createTestingModule({
        controllers: [OrderCancellationController],
        providers: [
          { provide: OrderCancellationService, useValue: service },
          {
            provide: IamService,
            useValue: {
              authenticate: async (token: string): Promise<AuthPrincipal> => ({
                userId: token === 'ops' ? ops.id : sellerOwner,
                tenantId: token === 'ops' ? null : tenantId,
                actorScope: token === 'ops' ? 'PLATFORM' : 'TENANT',
                sessionId: randomUUID(),
                email: 'qa@example.test',
                fullName: 'Synthetic QA',
                phone: null,
                avatarUrl: null,
                permissions: [],
                warehouseIds: [first.warehouse.id, second.warehouse.id],
                roles: [token === 'ops' ? 'OPS_DISPATCHER' : 'SELLER_OWNER'],
              }),
            },
          },
          { provide: ApiKeyManagementService, useValue: {} },
          I18nMessageService,
          { provide: APP_GUARD, useClass: AuthGuard },
          { provide: APP_GUARD, useClass: OrcaActionGuard },
          { provide: APP_FILTER, useClass: HttpExceptionFilter },
          { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
        ],
      }).compile();
      const http = httpModule.createNestApplication();
      http.useGlobalPipes(
        new ValidationPipe({
          transform: true,
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      );
      try {
        await http.listen(0, '127.0.0.1');
        const base = `http://127.0.0.1:${(http.getHttpServer().address() as AddressInfo).port}/v1/orders`;
        const candidatesUrl = `${base}/operations/cancellation-candidates?search=${encodeURIComponent(order.externalOrderCode)}`;
        const response = await fetch(candidatesUrl, {
          headers: { authorization: 'Bearer ops' },
        });
        expect(response.status).toBe(200);
        const envelope = (await response.json()) as {
          data: { items: { id: string }[] };
        };
        expect(envelope.data.items.map((row) => row.id)).toEqual([order.id]);
        expect(
          (
            await fetch(candidatesUrl, {
              headers: { authorization: 'Bearer owner' },
            })
          ).status,
        ).toBe(403);
        expect(
          (
            await fetch(candidatesUrl + '&tenantId=' + tenantId, {
              headers: { authorization: 'Bearer ops' },
            })
          ).status,
        ).toBe(400);
        await owner.platformUserWarehouse.update({
          where: { id: assignment.id },
          data: { revokedAt: await databaseNow() },
        });
        const revoked = await fetch(candidatesUrl, {
          headers: { authorization: 'Bearer ops' },
        });
        expect(revoked.status).toBe(200);
        expect(
          ((await revoked.json()) as { data: { items: unknown[] } }).data.items,
        ).toEqual([]);
        expect(
          (
            await fetch(`${base}/${order.id}/cancel`, {
              method: 'POST',
              headers: {
                authorization: 'Bearer ops',
                'content-type': 'application/json',
              },
              body: JSON.stringify({
                operationId: randomUUID(),
                expectedVersion: page.items[0]?.version ?? 0,
                reason: 'Assignment revoked',
              }),
            })
          ).status,
        ).toBe(403);
      } finally {
        await http.close();
      }
      await owner.platformUserWarehouse.update({
        where: { id: assignment.id },
        data: { revokedAt: await databaseNow() },
      });
      expect((await service.candidates(context, search)).items).toEqual([]);
      await expect(
        service.request(
          { ...context, action: 'order_cancel.create' },
          order.id,
          {
            operationId: randomUUID(),
            expectedVersion: page.items[0]?.version ?? 0,
            reason: 'Assignment revoked',
          },
        ),
      ).rejects.toMatchObject({ code: 'ORDERS.FORBIDDEN' });
    });
    it('P0 keeps a mismatched physical parcel count in DRAFT without handover or stock effects', async () => {
      const f = await bookedFixture();
      const manifest = (await f.packing.manifest(
        f.context(manager, 'handover.create'),
        { operationId: randomUUID(), shipmentIds: [f.shipment.id] },
      )) as { id: string };
      const stock = await owner.inventoryStock.findUniqueOrThrow({
        where: { id: f.stock.id },
      });
      const parcel = await owner.fulfillmentOrder.findUniqueOrThrow({
        where: { id: f.parcel.id },
      });
      const input = {
        operationId: randomUUID(),
        confirmedParcelCount: 2,
        carrierSignerName: 'Synthetic P0 driver',
        carrierAckRef: 'SYNTHETIC-P0-ACK',
        evidenceKey: await handoverPhoto(
          f.packing,
          f.context(staff, 'handover.update'),
          manifest.id,
        ),
      };

      await expect(
        f.packing.sign(f.context(staff, 'handover.update'), manifest.id, input),
      ).rejects.toMatchObject({ code: 'PACK.PARCEL_COUNT_MISMATCH' });

      expect(
        await owner.manifest.findUniqueOrThrow({ where: { id: manifest.id } }),
      ).toMatchObject({ status: 'DRAFT', signedAt: null });
      expect(
        await owner.fulfillmentOrder.findUniqueOrThrow({
          where: { id: f.parcel.id },
        }),
      ).toEqual(parcel);
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        }),
      ).toEqual(stock);
      expect(
        await owner.manifestShipment.findUniqueOrThrow({
          where: {
            manifestId_shipmentId: {
              manifestId: manifest.id,
              shipmentId: f.shipment.id,
            },
          },
        }),
      ).toMatchObject({ confirmedAt: null });
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: f.parcel.id, type: 'parcel.handed_over' },
        }),
      ).toBe(0);
      expect(
        await owner.fulfillmentOperation.count({
          where: { operationKey: input.operationId },
        }),
      ).toBe(0);
    });

    it('P0 denies signing after assignment revoke even with an already verified photograph', async () => {
      const f = await bookedFixture();
      const manifest = (await f.packing.manifest(
        f.context(manager, 'handover.create'),
        { operationId: randomUUID(), shipmentIds: [f.shipment.id] },
      )) as { id: string };
      const input = {
        operationId: randomUUID(),
        confirmedParcelCount: 1,
        carrierSignerName: 'Synthetic P0 driver',
        carrierAckRef: 'SYNTHETIC-P0-ACK',
        evidenceKey: await handoverPhoto(
          f.packing,
          f.context(staff, 'handover.update'),
          manifest.id,
        ),
      };
      const parcel = await owner.fulfillmentOrder.findUniqueOrThrow({
        where: { id: f.parcel.id },
      });
      const stock = await owner.inventoryStock.findUniqueOrThrow({
        where: { id: f.stock.id },
      });
      await owner.platformUserWarehouse.updateMany({
        where: { platformUserId: staff, warehouseId: f.warehouse.id },
        data: { revokedAt: await databaseNow() },
      });

      await expect(
        f.packing.sign(f.context(staff, 'handover.update'), manifest.id, input),
      ).rejects.toMatchObject({ code: 'PACK.FORBIDDEN' });

      expect(
        await owner.manifest.findUniqueOrThrow({ where: { id: manifest.id } }),
      ).toMatchObject({ status: 'DRAFT', signedAt: null });
      expect(
        await owner.fulfillmentOrder.findUniqueOrThrow({
          where: { id: f.parcel.id },
        }),
      ).toEqual(parcel);
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        }),
      ).toEqual(stock);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: f.parcel.id, type: 'parcel.handed_over' },
        }),
      ).toBe(0);
      expect(
        await owner.fulfillmentOperation.count({
          where: { operationKey: input.operationId },
        }),
      ).toBe(0);
    });

    it.each([
      ['SELLER_OWNER', false, false],
      ['SELLER_STAFF', false, false],
      ['ORCA_ADMIN', false, false],
      ['OPS_DISPATCHER', false, false],
      ['WAREHOUSE_MANAGER', true, false],
      ['WAREHOUSE_STAFF', true, true],
      ['ORCA_ACCOUNTANT', false, false],
    ] as const)(
      'P0 enforces %s draft and physical sign authority independently',
      async (roleCode, canDraft, canSign) => {
        const f = await bookedFixture();
        const actorId = randomUUID();
        const role = await owner.role.findUniqueOrThrow({
          where: { code: roleCode },
        });
        const tenantActor =
          roleCode === 'SELLER_OWNER' || roleCode === 'SELLER_STAFF';
        if (tenantActor) {
          await owner.user.create({
            data: {
              id: actorId,
              tenantId,
              email: `${actorId}@example.test`,
              passwordHash: 'synthetic-only',
              fullName: 'Synthetic P0 seller',
            },
          });
          await owner.userRole.create({
            data: { userId: actorId, roleId: role.id, tenantId },
          });
        } else {
          await owner.platformUser.create({
            data: {
              id: actorId,
              email: `${actorId}@example.test`,
              passwordHash: 'synthetic-only',
              fullName: 'Synthetic P0 platform actor',
            },
          });
          await owner.platformUserRole.create({
            data: { platformUserId: actorId, roleId: role.id },
          });
          await owner.platformUserWarehouse.create({
            data: {
              id: randomUUID(),
              platformUserId: actorId,
              warehouseId: f.warehouse.id,
            },
          });
        }
        const context = (
          action: OrcaDatabaseContext['action'],
        ): OrcaDatabaseContext =>
          tenantActor
            ? { actorScope: 'TENANT', sellerUserId: actorId, tenantId, action }
            : f.context(actorId, action);
        const draft = {
          operationId: randomUUID(),
          shipmentIds: [f.shipment.id],
        };
        let manifest: { id: string };
        if (canDraft) {
          manifest = (await f.packing.manifest(
            context('handover.create'),
            draft,
          )) as { id: string };
        } else {
          await expect(
            f.packing.manifest(context('handover.create'), draft),
          ).rejects.toMatchObject({ code: 'PACK.FORBIDDEN' });
          expect(
            await owner.manifestShipment.count({
              where: { shipmentId: f.shipment.id },
            }),
          ).toBe(0);
          expect(
            await owner.fulfillmentOperation.count({
              where: { operationKey: draft.operationId },
            }),
          ).toBe(0);
          manifest = (await f.packing.manifest(
            f.context(manager, 'handover.create'),
            { ...draft, operationId: randomUUID() },
          )) as { id: string };
        }
        const input = {
          operationId: randomUUID(),
          confirmedParcelCount: 1,
          carrierSignerName: 'Synthetic P0 driver',
          carrierAckRef: 'SYNTHETIC-P0-ACK',
          evidenceKey: await handoverPhoto(
            f.packing,
            f.context(canSign ? actorId : staff, 'handover.update'),
            manifest.id,
          ),
        };
        const stock = await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        });
        if (canSign) {
          await expect(
            f.packing.sign(context('handover.update'), manifest.id, input),
          ).resolves.toMatchObject({ id: manifest.id, status: 'SIGNED' });
        } else {
          await expect(
            f.packing.sign(context('handover.update'), manifest.id, input),
          ).rejects.toMatchObject({ code: 'PACK.FORBIDDEN' });
        }
        expect(
          await owner.manifest.findUniqueOrThrow({
            where: { id: manifest.id },
          }),
        ).toMatchObject({ status: canSign ? 'SIGNED' : 'DRAFT' });
        expect(
          await owner.fulfillmentOrder.findUniqueOrThrow({
            where: { id: f.parcel.id },
          }),
        ).toMatchObject({
          status: canSign ? 'HANDED_OVER' : 'LABEL_CREATED',
          handedOverAt: canSign ? expect.any(Date) : null,
        });
        expect(
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          }),
        ).toEqual(stock);
        expect(
          await owner.outboxEvent.count({
            where: { aggregateId: f.parcel.id, type: 'parcel.handed_over' },
          }),
        ).toBe(canSign ? 1 : 0);
        expect(
          await owner.fulfillmentOperation.count({
            where: { operationKey: input.operationId },
          }),
        ).toBe(canSign ? 1 : 0);
      },
    );

    it('Sprint6 signs immutable handover with live Staff authority and rejects subsequent whole-order cancellation', async () => {
      const f = await bookedFixture();
      const command = {
        operationId: randomUUID(),
        shipmentIds: [f.shipment.id],
      };
      const manifest = (await f.packing.manifest(
        f.context(manager, 'handover.create'),
        command,
      )) as { id: string };
      expect(
        await f.packing.manifest(
          f.context(manager, 'handover.create'),
          command,
        ),
      ).toEqual(manifest);
      const input = {
        confirmedParcelCount: 1,
        operationId: randomUUID(),
        carrierSignerName: 'Synthetic driver',
        carrierAckRef: 'SYNTHETIC-ACK',
        evidenceKey: await handoverPhoto(
          f.packing,
          f.context(staff, 'handover.update'),
          manifest.id,
        ),
      };
      await expect(
        f.packing.sign(
          f.context(manager, 'handover.update'),
          manifest.id,
          input,
        ),
      ).rejects.toMatchObject({ code: 'PACK.FORBIDDEN' });
      expect(
        await f.packing.sign(
          f.context(staff, 'handover.update'),
          manifest.id,
          input,
        ),
      ).toMatchObject({ status: 'SIGNED' });
      expect(
        await f.packing.sign(
          f.context(staff, 'handover.update'),
          manifest.id,
          input,
        ),
      ).toMatchObject({ status: 'SIGNED' });
      const evidence = await owner.outboxEvent.findFirstOrThrow({
        where: { aggregateId: f.parcel.id, type: 'parcel.handed_over' },
      });
      expect(evidence.payload).toMatchObject({
        carrierSignerName: input.carrierSignerName,
        carrierAckRef: input.carrierAckRef,
        actorId: staff,
      });
      await expect(
        owner.manifestShipment.deleteMany({
          where: { manifestId: manifest.id },
        }),
      ).rejects.toThrow();
      const cancellation = new OrderCancellationService(
        app,
        appModule.get(InventoryFacade),
        {} as DispatchCarrierDirectory,
        {} as CarrierBookingClient,
      );
      const parent = await owner.order.findUniqueOrThrow({
        where: { id: f.order.id },
      });
      await expect(
        cancellation.request(sellerContext('order_cancel.create'), f.order.id, {
          operationId: randomUUID(),
          expectedVersion: parent.version,
          reason: 'Too late',
        }),
      ).rejects.toMatchObject({ code: 'ORDERS.ALREADY_HANDED_OVER' });
    });
    it('Sprint6 cancellation blocks draft handover and retains picked stock on carrier uncertainty until confirmed retry', async () => {
      const f = await bookedFixture();
      const manifest = (await f.packing.manifest(
        f.context(manager, 'handover.create'),
        { operationId: randomUUID(), shipmentIds: [f.shipment.id] },
      )) as { id: string };
      const client = {
        resolve: jest.fn().mockResolvedValue({ kind: 'UNRESOLVED' }),
        cancel: jest.fn().mockResolvedValue(undefined),
      };
      const directory = {
        resolve: jest.fn().mockResolvedValue({
          carrier: 'GHN',
          environment: 'SANDBOX',
          baseUrl: 'http://synthetic.invalid',
          apiToken: 'synthetic',
        }),
      };
      const cancellation = new OrderCancellationService(
        app,
        appModule.get(InventoryFacade),
        directory as unknown as DispatchCarrierDirectory,
        client as unknown as CarrierBookingClient,
      );
      const current = await owner.order.findUniqueOrThrow({
        where: { id: f.order.id },
      });
      await cancellation.request(
        sellerContext('order_cancel.create'),
        f.order.id,
        {
          operationId: randomUUID(),
          expectedVersion: current.version,
          reason: 'Synthetic carrier retry',
        },
      );
      await expect(
        f.packing.sign(f.context(staff, 'handover.update'), manifest.id, {
          confirmedParcelCount: 1,
          operationId: randomUUID(),
          carrierSignerName: 'Driver',
          carrierAckRef: 'ACK',
          evidenceKey: await handoverPhoto(
            f.packing,
            f.context(staff, 'handover.update'),
            manifest.id,
          ),
        }),
      ).rejects.toMatchObject({ code: 'PACK.ORDER_BLOCKED' });
      const runner = new OrderCancellationService(
        worker,
        workerModule.get(InventoryFacade),
        directory as unknown as DispatchCarrierDirectory,
        client as unknown as CarrierBookingClient,
      );
      await runner.sweep();
      expect(
        await cancellation.status(
          sellerContext('order_cancel.read'),
          f.order.id,
        ),
      ).toMatchObject({
        status: 'EXCEPTION',
        code: 'ORDERS.CARRIER_CANCEL_UNVERIFIED',
      });
      expect(
        await owner.shipment.findUniqueOrThrow({
          where: { id: f.shipment.id },
        }),
      ).toMatchObject({ active: true, bookingState: 'CANCEL_UNKNOWN' });
      expect(
        await owner.putawayTask.count({
          where: { lotId: f.lot.id, taskKind: 'PUTBACK' },
        }),
      ).toBe(0);
      client.resolve.mockResolvedValue({
        kind: 'FOUND',
        trackingNumber: f.shipment.trackingNumber,
      });
      client.cancel.mockRejectedValueOnce(new Error('Synthetic refusal'));
      await owner.$executeRaw`UPDATE order_cancellations SET next_attempt_at=now() WHERE order_id=${f.order.id}::uuid`;
      await runner.sweep();
      expect(
        await cancellation.status(
          sellerContext('order_cancel.read'),
          f.order.id,
        ),
      ).toMatchObject({ status: 'EXCEPTION' });
      await owner.$executeRaw`UPDATE order_cancellations SET next_attempt_at=now() WHERE order_id=${f.order.id}::uuid`;
      await runner.sweep();
      expect(
        await cancellation.status(
          sellerContext('order_cancel.read'),
          f.order.id,
        ),
      ).toMatchObject({ status: 'CANCELLED' });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        }),
      ).toMatchObject({ onHandQty: 2, reservedQty: 0 });
      expect(
        await owner.putawayTask.count({
          where: { lotId: f.lot.id, taskKind: 'PUTBACK' },
        }),
      ).toBe(1);
    });
    it('Sprint6 serializes a simultaneous physical handover and whole-parent cancellation', async () => {
      const f = await bookedFixture();
      const manifest = (await f.packing.manifest(
        f.context(manager, 'handover.create'),
        { operationId: randomUUID(), shipmentIds: [f.shipment.id] },
      )) as { id: string };
      const directory = {
        resolve: async () => ({
          carrier: 'GHN',
          environment: 'SANDBOX',
          baseUrl: 'http://synthetic.invalid',
          apiToken: 'synthetic',
        }),
      } as unknown as DispatchCarrierDirectory;
      const client = {
        resolve: async () => ({
          kind: 'FOUND',
          trackingNumber: f.shipment.trackingNumber,
        }),
        cancel: async () => undefined,
      } as unknown as CarrierBookingClient;
      const service = new OrderCancellationService(
          app,
          appModule.get(InventoryFacade),
          directory,
          client,
        ),
        parent = await owner.order.findUniqueOrThrow({
          where: { id: f.order.id },
        });
      const racePhoto = await handoverPhoto(
        f.packing,
        f.context(staff, 'handover.update'),
        manifest.id,
      );
      const outcomes = await Promise.allSettled([
        service.request(sellerContext('order_cancel.create'), parent.id, {
          operationId: randomUUID(),
          expectedVersion: parent.version,
          reason: 'Synthetic simultaneous cancellation',
        }),
        f.packing.sign(f.context(staff, 'handover.update'), manifest.id, {
          confirmedParcelCount: 1,
          operationId: randomUUID(),
          carrierAckRef: 'RACE-ACK',
          evidenceKey: racePhoto,
          carrierSignerName: 'Synthetic driver',
        }),
      ]);
      expect(outcomes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const signed = await owner.manifest.findUniqueOrThrow({
        where: { id: manifest.id },
      });
      if (signed.status === 'SIGNED') {
        expect(
          await owner.orderCancellation.count({
            where: { orderId: parent.id },
          }),
        ).toBe(0);
      } else {
        await new OrderCancellationService(
          worker,
          workerModule.get(InventoryFacade),
          directory,
          client,
        ).sweep();
        expect(
          await service.status(sellerContext('order_cancel.read'), parent.id),
        ).toMatchObject({ status: 'CANCELLED' });
        expect(
          await owner.fulfillmentOrder.findUniqueOrThrow({
            where: { id: f.parcel.id },
          }),
        ).toMatchObject({ status: 'CANCELLED', handedOverAt: null });
      }
    });
    it('Sprint6 cancels all warehouses after a partial pick without restoring physically picked stock', async () => {
      const a = await fixture(),
        b = await fixture(),
        parent = await a.order(2);
      await owner.orderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          orderId: parent.id,
          productId: b.product.id,
          qty: 1,
          unitPrice: '100000',
        },
      });
      await allocation.allocate(tenantId, parent.id);
      expect(
        await owner.fulfillmentOrder.count({
          where: { parentOrderId: parent.id },
        }),
      ).toBe(2);
      const wave = await picking.createWave(
        {
          clientScanId: randomUUID(),
          assigneeId: staff,
          cutoffAt: (await databaseNow()).toISOString(),
        },
        a.context(manager, 'execution.create'),
      );
      if (
        !wave ||
        typeof wave !== 'object' ||
        Array.isArray(wave) ||
        typeof wave['waveId'] !== 'string'
      )
        throw new Error('Wave missing');
      const line = (
        await picking.lines(wave['waveId'], a.context(staff, 'execution.read'))
      ).lines[0];
      if (!line) throw new Error('Pick line missing');
      await picking.confirm(
        line.id,
        {
          clientScanId: randomUUID(),
          expectedVersion: line.version,
          binScan: line.binCode,
          skuScan: line.sku,
          lotScan: line.lotCode,
          qty: 1,
        },
        a.context(staff, 'inventory.update'),
      );
      const service = new OrderCancellationService(
          app,
          appModule.get(InventoryFacade),
          {} as DispatchCarrierDirectory,
          {} as CarrierBookingClient,
        ),
        current = await owner.order.findUniqueOrThrow({
          where: { id: parent.id },
        });
      await service.request(sellerContext('order_cancel.create'), parent.id, {
        operationId: randomUUID(),
        expectedVersion: current.version,
        reason: 'Synthetic multiwarehouse cancellation',
      });
      await cancellationWorker().sweep();
      expect(
        await owner.fulfillmentOrder.count({
          where: { parentOrderId: parent.id, status: 'CANCELLED' },
        }),
      ).toBe(2);
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: a.stock.id },
        }),
      ).toMatchObject({ onHandQty: 3, reservedQty: 0 });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: b.stock.id },
        }),
      ).toMatchObject({ onHandQty: 4, reservedQty: 0 });
      expect(
        await owner.putawayTask.findMany({
          where: { lotId: { in: [a.lot.id, b.lot.id] }, taskKind: 'PUTBACK' },
          select: { qty: true, warehouseId: true },
        }),
      ).toEqual([{ qty: 1, warehouseId: a.warehouse.id }]);
    });
    it('Sprint6 verifies packed contents, measurements, live role, replay and operational field privacy', async () => {
      const f = await pickedFixture(),
        packing = appModule.get(PackingService);
      const detail = await packing.detail(
        f.context(staff, 'packing.read'),
        f.parcel.id,
      );
      expect(detail.items[0]).toMatchObject({
        qty: 2,
        pickedQty: 2,
        sku: f.product.sku,
      });
      expect(detail).not.toHaveProperty('codAmount');
      expect(JSON.stringify(detail)).not.toContain('unitPrice');
      const input = {
        operationId: randomUUID(),
        expectedVersion: f.parcel.version,
        actualWeightG: 100,
        actualLengthCm: '10',
        actualWidthCm: '8',
        actualHeightCm: '5',
        contents: detail.items.map((i) => ({ itemId: i.id, qty: i.qty })),
        materials: [{ materialCode: 'BOX', qty: '1', unit: 'UNIT' }],
      };
      await expect(
        packing.pack(f.context(manager, 'packing.create'), f.parcel.id, input),
      ).rejects.toMatchObject({ code: 'PACK.FORBIDDEN' });
      await expect(
        packing.pack(f.context(staff, 'packing.create'), f.parcel.id, {
          ...input,
          contents: input.contents.map((i) => ({ ...i, qty: 1 })),
        }),
      ).rejects.toMatchObject({ code: 'PACK.CONTENTS_MISMATCH' });
      expect(
        await owner.packingRecord.count({
          where: { fulfillmentOrderId: f.parcel.id },
        }),
      ).toBe(0);
      const first = await packing.pack(
        f.context(staff, 'packing.create'),
        f.parcel.id,
        input,
      );
      expect(first).toMatchObject({ status: 'PACKED' });
      expect(
        await packing.pack(
          f.context(staff, 'packing.create'),
          f.parcel.id,
          input,
        ),
      ).toEqual(first);
      await expect(
        packing.pack(f.context(staff, 'packing.create'), f.parcel.id, {
          ...input,
          actualWeightG: 101,
        }),
      ).rejects.toMatchObject({ code: 'PACK.IDEMPOTENCY_CONFLICT' });
      expect(
        await owner.outboxEvent.count({
          where: {
            type: 'package.packed',
            tenantId,
            aggregateId: (first as { id: string }).id,
          },
        }),
      ).toBe(1);
      await worker.withSystemJobContext(
        'allocation_relay',
        'outbox.read',
        (tx) => tx.$executeRaw`SELECT public.orca_pack_billing_relay()`,
      );
      await worker.withSystemJobContext(
        'allocation_relay',
        'outbox.read',
        (tx) => tx.$executeRaw`SELECT public.orca_pack_billing_relay()`,
      );
      const material = await owner.packingMaterialUsage.findFirstOrThrow({
        where: { packingRecordId: (first as { id: string }).id },
      });
      expect(
        await owner.outboxEvent.count({
          where: {
            type: 'billing.service_requested',
            aggregateId: material.id,
          },
        }),
      ).toBe(1);
      await owner.platformUserWarehouse.updateMany({
        where: { platformUserId: staff, warehouseId: f.warehouse.id },
        data: { revokedAt: await databaseNow() },
      });
      await expect(
        packing.pack(f.context(staff, 'packing.create'), f.parcel.id, input),
      ).rejects.toMatchObject({ code: 'PACK.FORBIDDEN' });
    });
    it('Sprint6 holds repeat refusals below threshold only within the same seller', async () => {
      const f = await bookedFixture(),
        candidate = await (await fixture()).order(1);
      await owner.trackingEvent.create({
        data: {
          tenantId,
          shipmentId: f.shipment.id,
          externalEventId: randomUUID(),
          eventCode: 'RECIPIENT_REFUSED',
          standardStatus: 'CREATED',
          eventTime: await databaseNow(),
        },
      });
      const policy = new OrderPolicyService(app, {} as OrderAddressDirectory),
        before = await policy.policy(sellerContext('order_policy.read'));
      const saved = await policy.savePolicy(
        sellerContext('order_policy.update'),
        {
          expectedVersion: before.version,
          holdRiskyCod: true,
          holdCodMinAmount: '1000000',
        },
      );
      const decision = (tenant: string, id: string) =>
        worker.withOrcaContext(
          {
            actorScope: 'SYSTEM',
            systemJob: 'order_normalize',
            jobId: id,
            tenantId: tenant,
            action: 'orders.update',
          },
          (tx) =>
            tx.$queryRaw<
              { held: boolean }[]
            >`SELECT public.orca_order_requires_cod_hold(${id}::uuid) AS held`,
        );
      try {
        expect(await decision(tenantId, candidate.id)).toEqual([
          { held: true },
        ]);
        const stranger = await owner.tenant.create({
          data: {
            id: randomUUID(),
            name: 'Synthetic unrelated seller',
            slug: randomUUID(),
          },
        });
        const foreign = await owner.order.create({
          data: {
            tenantId: stranger.id,
            id: randomUUID(),
            externalOrderCode: randomUUID(),
            sourceChannel: 'synthetic',
            recipientName: 'Synthetic recipient',
            recipientPhone: candidate.recipientPhone,
            recipientAddress: 'Synthetic address',
            toProvinceCode: '01',
            toWardCode: '00001',
            declaredValue: '200000',
            codAmount: '200000',
            totalAmount: '200000',
            customerShippingFee: '0',
            shippingFeePayer: 'RECIPIENT',
            status: 'RECEIVED',
          },
        });
        await owner.tenantSetting.create({
          data: {
            id: randomUUID(),
            tenantId: stranger.id,
            key: 'HOLD_RISKY_COD',
            value: 'true',
          },
        });
        expect(await decision(stranger.id, foreign.id)).toEqual([
          { held: false },
        ]);
        expect(await decision(stranger.id, candidate.id)).toEqual([
          { held: false },
        ]);
      } finally {
        await policy.savePolicy(sellerContext('order_policy.update'), {
          expectedVersion: saved.version,
          holdRiskyCod: before.holdRiskyCod,
          holdCodMinAmount: before.holdCodMinAmount,
        });
      }
    });
    it('Sprint6 configures owner-only versioned COD policy and resumes held orders without stock reservation', async () => {
      const f = await fixture(),
        order = await f.order(1);
      const directory = {
        get: async () => [
          { code: '01', type: 'PROVINCE', parentCode: null },
          { code: '00001', type: 'WARD', parentCode: '01' },
        ],
      } as unknown as OrderAddressDirectory;
      const policy = new OrderPolicyService(app, directory),
        before = await policy.policy(sellerContext('order_policy.read'));
      const saved = await policy.savePolicy(
        sellerContext('order_policy.update'),
        {
          expectedVersion: before.version,
          holdRiskyCod: true,
          holdCodMinAmount: '200000',
        },
      );
      try {
        await owner.order.update({
          where: { id: order.id },
          data: { status: 'RECEIVED' },
        });
        await new OrderNormalizerService(worker, directory).normalize({
          orderId: order.id,
          tenantId,
          eventId: randomUUID(),
        });
        const held = await owner.order.findUniqueOrThrow({
          where: { id: order.id },
        });
        expect(held).toMatchObject({
          status: 'ON_HOLD',
          holdReason: 'HOLD_RISKY_COD',
        });
        expect(
          await owner.fulfillmentOrder.count({
            where: { parentOrderId: order.id },
          }),
        ).toBe(0);
        await expect(
          policy.transition(
            sellerContext('orders.update'),
            order.id,
            held.version - 1,
            'CONFIRM_HOLD',
          ),
        ).rejects.toMatchObject({ code: 'ORDERS.STALE_VERSION' });
        expect(
          await policy.transition(
            sellerContext('orders.update'),
            order.id,
            held.version,
            'CONFIRM_HOLD',
          ),
        ).toMatchObject({ status: 'VALIDATED' });
      } finally {
        await policy.savePolicy(sellerContext('order_policy.update'), {
          expectedVersion: saved.version,
          holdRiskyCod: false,
          holdCodMinAmount: before.holdCodMinAmount,
        });
      }
    });
    it('Sprint6 cancellation releases only unpicked reservations after confirmation, with durable replay', async () => {
      const f = await fixture(4),
        order = await f.order(2);
      await allocation.allocate(tenantId, order.id);
      const current = await owner.order.findUniqueOrThrow({
          where: { id: order.id },
        }),
        service = new OrderCancellationService(
          app,
          appModule.get(InventoryFacade),
          {} as DispatchCarrierDirectory,
          {} as CarrierBookingClient,
        );
      const input = {
        operationId: randomUUID(),
        expectedVersion: current.version,
        reason: 'Synthetic cancellation',
      };
      expect(
        await service.request(
          sellerContext('order_cancel.create'),
          order.id,
          input,
        ),
      ).toMatchObject({ status: 'PENDING' });
      expect(
        await service.request(
          sellerContext('order_cancel.create'),
          order.id,
          input,
        ),
      ).toMatchObject({ status: 'PENDING' });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        }),
      ).toMatchObject({ onHandQty: 4, reservedQty: 2 });
      await cancellationWorker().sweep();
      expect(
        await service.status(sellerContext('order_cancel.read'), order.id),
      ).toMatchObject({ status: 'CANCELLED', code: null });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        }),
      ).toMatchObject({ onHandQty: 4, reservedQty: 0 });
      expect(
        await owner.putawayTask.count({
          where: { tenantId, taskKind: 'PUTBACK', lotId: f.lot.id },
        }),
      ).toBe(0);
    });
    it('Sprint6 picked cancellation creates one putback and restores no stock until an exact physical scan', async () => {
      const f = await pickedFixture(),
        service = new OrderCancellationService(
          app,
          appModule.get(InventoryFacade),
          {} as DispatchCarrierDirectory,
          {} as CarrierBookingClient,
        );
      const current = await owner.order.findUniqueOrThrow({
        where: { id: f.order.id },
      });
      await service.request(sellerContext('order_cancel.create'), f.order.id, {
        operationId: randomUUID(),
        expectedVersion: current.version,
        reason: 'Synthetic picked cancellation',
      });
      await cancellationWorker().sweep();
      expect(
        await service.status(sellerContext('order_cancel.read'), f.order.id),
      ).toMatchObject({ status: 'CANCELLED' });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        }),
      ).toMatchObject({ onHandQty: 2, reservedQty: 0 });
      const task = await owner.putawayTask.findFirstOrThrow({
          where: { tenantId, taskKind: 'PUTBACK', lotId: f.lot.id },
        }),
        putback = appModule.get(CancellationPutbackService);
      const input = {
        operationId: randomUUID(),
        expectedVersion: task.version,
        binCode: f.bin.code,
        sku: f.product.sku,
        lotCode: f.lot.lotCode,
        qty: 2,
      };
      await expect(
        putback.confirm(f.context(staff, 'inventory.update'), task.id, {
          ...input,
          lotCode: 'WRONG',
        }),
      ).rejects.toMatchObject({ code: 'INVENTORY.SCAN_MISMATCH' });
      const first = await putback.confirm(
        f.context(staff, 'inventory.update'),
        task.id,
        input,
      );
      expect(
        await putback.confirm(
          f.context(staff, 'inventory.update'),
          task.id,
          input,
        ),
      ).toEqual(first);
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        }),
      ).toMatchObject({ onHandQty: 4, reservedQty: 0 });
      expect(
        await owner.inventoryTransaction.count({
          where: { tenantId, refId: task.id, type: 'PUTBACK' },
        }),
      ).toBe(1);
    });
    it('Sprint6 sends blocked picked goods to quarantine on physical cancellation putback', async () => {
      const f = await pickedFixture(),
        service = new OrderCancellationService(
          app,
          appModule.get(InventoryFacade),
          {} as DispatchCarrierDirectory,
          {} as CarrierBookingClient,
        ),
        parent = await owner.order.findUniqueOrThrow({
          where: { id: f.order.id },
        });
      await service.request(sellerContext('order_cancel.create'), parent.id, {
        operationId: randomUUID(),
        expectedVersion: parent.version,
        reason: 'Synthetic blocked putback',
      });
      await cancellationWorker().sweep();
      const waiting = await f.sourceFixture.order(3);
      await allocation.allocate(tenantId, waiting.id);
      expect(
        await owner.order.findUniqueOrThrow({ where: { id: waiting.id } }),
      ).toMatchObject({ status: 'BACKORDER' });
      const task = await owner.putawayTask.findFirstOrThrow({
        where: { lotId: f.lot.id, taskKind: 'PUTBACK' },
      });
      const zone = await owner.warehouseZone.create({
        data: {
          warehouseId: f.warehouse.id,
          code: 'QUARANTINE',
          isActive: true,
          zoneType: 'QUARANTINE',
        },
      });
      const bin = await owner.binLocation.create({
        data: {
          warehouseId: f.warehouse.id,
          zoneId: zone.id,
          code: 'QUARANTINE-1',
          barcode: randomUUID(),
          isActive: true,
          maxWeightG: 100000,
          maxVolumeM3: '10',
        },
      });
      await owner.productLot.update({
        where: { id: f.lot.id },
        data: { status: 'RECALLED' },
      });
      const putback = appModule.get(CancellationPutbackService),
        input = {
          operationId: randomUUID(),
          expectedVersion: task.version,
          sku: f.product.sku,
          lotCode: f.lot.lotCode,
          binCode: f.bin.code,
          qty: 2,
        };
      await expect(
        putback.confirm(f.context(staff, 'inventory.update'), task.id, input),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_BIN' });
      await expect(
        putback.confirm(f.context(manager, 'inventory.update'), task.id, {
          ...input,
          binCode: bin.code,
        }),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      await putback.confirm(f.context(staff, 'inventory.update'), task.id, {
        ...input,
        binCode: bin.code,
      });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        }),
      ).toMatchObject({ onHandQty: 2, reservedQty: 0 });
      expect(
        await owner.inventoryStock.findFirstOrThrow({
          where: { lotId: f.lot.id, binId: bin.id },
        }),
      ).toMatchObject({
        stockState: 'QUARANTINE',
        onHandQty: 2,
        reservedQty: 0,
      });
      const wakeups = await worker.withSystemJobContext(
        'allocation_relay',
        'outbox.read',
        (tx) =>
          tx.$queryRaw<
            { order_id: string }[]
          >`SELECT * FROM public.orca_allocation_events()`,
      );
      expect(wakeups.some((row) => row.order_id === waiting.id)).toBe(false);
      expect(
        await owner.order.findUniqueOrThrow({ where: { id: waiting.id } }),
      ).toMatchObject({ status: 'BACKORDER' });
    });
    it.each(['recipientName', 'recipientAddress'] as const)(
      'QA rejects blank correction %s without persisting invalid recipient data',
      async (field) => {
        const f = await fixture(),
          created = await f.order(1);
        const invalid = await owner.order.update({
          where: { id: created.id },
          data: { status: 'FAILED', holdReason: 'VALIDATION_FAILED' },
        });
        const lifecycle = new OrderLifecycleService(app, {
          get: async () => [
            { code: '01', type: 'PROVINCE', parentCode: null },
            { code: '00001', type: 'WARD', parentCode: '01' },
          ],
        } as unknown as OrderAddressDirectory);
        const input = {
          expectedVersion: invalid.version,
          recipientName: 'QA recipient',
          recipientPhone: '0900000001',
          recipientAddress: 'QA corrected address',
          toProvinceCode: '01',
          toWardCode: '00001',
          [field]: '     ',
        };
        await expect(
          lifecycle.transition(
            {
              actorScope: 'TENANT',
              sellerUserId: sellerOwner,
              tenantId,
              action: 'orders.update',
            },
            created.id,
            invalid.version,
            'CORRECTION',
            input,
          ),
        ).rejects.toMatchObject({ code: 'ORDERS.INVALID_CORRECTION' });
        expect(
          await owner.order.findUniqueOrThrow({ where: { id: created.id } }),
        ).toMatchObject({
          recipientName: invalid.recipientName,
          recipientAddress: invalid.recipientAddress,
          version: invalid.version,
        });
        expect(
          await owner.orderStatusHistory.count({
            where: { orderId: created.id },
          }),
        ).toBe(0);
      },
    );
    it('QA finishes mixed delivered and returned parcels with an explicit terminal exception', async () => {
      const f = await bookedFixture();
      for (const code of ['DELIVERED', 'RETURNED'])
        await owner.standardShipmentStatus.upsert({
          where: { code },
          create: { code, name: code, isTerminal: true },
          update: { isTerminal: true },
        });
      const child = await owner.fulfillmentOrder.create({
        data: {
          tenantId,
          parentOrderId: f.order.id,
          warehouseId: f.warehouse.id,
          sequenceNo: 2,
          codAmount: '0',
          chargeableWeightG: 100,
          status: 'PACKED',
        },
      });
      await owner.packingRecord.create({
        data: {
          tenantId,
          warehouseId: f.warehouse.id,
          fulfillmentOrderId: child.id,
          actualWeightG: 100,
          actualLengthCm: '10',
          actualWidthCm: '8',
          actualHeightCm: '5',
          contentVerifiedAt: await databaseNow(),
          packedAt: await databaseNow(),
          packedByPlatformUserId: staff,
        },
      });
      await owner.shipment.update({
        where: { id: f.shipment.id },
        data: { status: 'DELIVERED' },
      });
      await owner.shipment.create({
        data: {
          tenantId,
          warehouseId: f.warehouse.id,
          fulfillmentOrderId: child.id,
          carrierId: f.shipment.carrierId,
          serviceId: f.shipment.serviceId,
          carrierAccountId: f.account.id,
          trackingNumber: randomUUID(),
          chargeableWeightG: 100,
          shippingFee: '0',
          status: 'RETURNED',
          bookingState: 'CONFIRMED',
        },
      });
      const emit = () =>
        owner.outboxEvent.create({
          data: {
            tenantId,
            aggregateType: 'shipment',
            aggregateId: f.shipment.id,
            type: 'shipment.status_changed',
            payload: { status: 'IN_TRANSIT' },
          },
        });
      const rollup = () =>
        worker.withSystemJobContext(
          'order_aggregate',
          'orders.update',
          (tx) => tx.$executeRaw`SELECT public.orca_rollup_order_events()`,
        );
      await emit();
      await rollup();
      await emit();
      await rollup();
      expect(
        await owner.order.findUniqueOrThrow({ where: { id: f.order.id } }),
      ).toMatchObject({ status: 'COMPLETED_WITH_EXCEPTION' });
      expect(
        await owner.orderStatusHistory.count({
          where: { orderId: f.order.id, reason: 'ALL_CHILD_STATUS_ROLLUP' },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: f.order.id, type: 'order.status_changed' },
        }),
      ).toBe(1);
    });
    it('Sprint6 rolls up every child from committed shipment state and ignores duplicate or late wakeups', async () => {
      const f = await bookedFixture();
      const other = await owner.fulfillmentOrder.create({
        data: {
          tenantId,
          parentOrderId: f.order.id,
          warehouseId: f.warehouse.id,
          sequenceNo: 2,
          codAmount: '0',
          chargeableWeightG: 100,
          status: 'PACKED',
        },
      });
      await owner.packingRecord.create({
        data: {
          tenantId,
          warehouseId: f.warehouse.id,
          fulfillmentOrderId: other.id,
          actualWeightG: 100,
          actualLengthCm: '10',
          actualWidthCm: '8',
          actualHeightCm: '5',
          contentVerifiedAt: await databaseNow(),
          packedAt: await databaseNow(),
          packedByPlatformUserId: staff,
        },
      });
      await owner.standardShipmentStatus.upsert({
        where: { code: 'DELIVERED' },
        create: { code: 'DELIVERED', name: 'Delivered', isTerminal: true },
        update: {},
      });
      await owner.shipment.update({
        where: { id: f.shipment.id },
        data: { status: 'DELIVERED' },
      });
      const second = await owner.shipment.create({
        data: {
          tenantId,
          warehouseId: f.warehouse.id,
          fulfillmentOrderId: other.id,
          carrierId: f.shipment.carrierId,
          serviceId: f.shipment.serviceId,
          carrierAccountId: f.account.id,
          trackingNumber: randomUUID(),
          chargeableWeightG: 100,
          shippingFee: '0',
          status: 'CREATED',
          bookingState: 'CONFIRMED',
        },
      });
      const emit = () =>
        owner.outboxEvent.create({
          data: {
            tenantId,
            aggregateType: 'shipment',
            aggregateId: f.shipment.id,
            type: 'shipment.status_changed',
            payload: { status: 'IN_TRANSIT' },
          },
        });
      const rollup = () =>
        worker.withSystemJobContext(
          'order_aggregate',
          'orders.update',
          (tx) => tx.$executeRaw`SELECT public.orca_rollup_order_events()`,
        );
      await emit();
      await rollup();
      expect(
        await owner.order.findUniqueOrThrow({ where: { id: f.order.id } }),
      ).toMatchObject({ status: 'PARTIALLY_DELIVERED' });
      await rollup();
      expect(
        await owner.orderStatusHistory.count({
          where: { orderId: f.order.id, toStatus: 'PARTIALLY_DELIVERED' },
        }),
      ).toBe(1);
      await owner.shipment.update({
        where: { id: second.id },
        data: { status: 'DELIVERED' },
      });
      await emit();
      await rollup();
      await emit();
      await rollup();
      expect(
        await owner.order.findUniqueOrThrow({ where: { id: f.order.id } }),
      ).toMatchObject({ status: 'DELIVERED' });
      expect(
        await owner.orderStatusHistory.count({
          where: { orderId: f.order.id, toStatus: 'DELIVERED' },
        }),
      ).toBe(1);
    });
    async function trackingFixture(hasTracking?: boolean) {
      const inventory = await fixture();
      const carrier = await owner.carrier.upsert({
        where: { code: 'GHN' },
        create: { code: 'GHN', name: 'Synthetic GHN tracking' },
        update: {},
      });
      const service = await owner.carrierService.create({
        data: {
          carrierId: carrier.id,
          code: randomUUID(),
          name: 'Synthetic tracking service',
          transportMode: 'ROAD',
          volumetricDivisor: 6000,
        },
      });
      const account = await owner.carrierAccount.create({
        data: {
          warehouseId: inventory.warehouse.id,
          carrierId: carrier.id,
          environment: 'SANDBOX',
          authType: 'API_TOKEN',
          encryptedCredentials: { synthetic: true },
          maskedPreview: 'synthetic',
          pickupMapping: {},
          status: 'CONNECTED',
          keyVersion: 'synthetic',
        },
      });
      const callbackTrackingNumber = `GHN-${randomUUID().replaceAll('-', '').slice(0, 20)}`;
      let uncertain: Parameters<typeof bookedFixture>[1];
      if (hasTracking !== undefined) {
        const tenant = await owner.tenant.findUniqueOrThrow({
          where: { id: tenantId },
        });
        const contract = await owner.sellerContract.findUniqueOrThrow({
          where: { id: tenant.currentContractId ?? '' },
        });
        if (!contract.freightTariffVersionId)
          throw new Error('Missing fixture freight tariff');
        uncertain = {
          trackingNumber: hasTracking ? callbackTrackingNumber : null,
          contractId: contract.id,
          freightTariffId: contract.freightTariffVersionId,
        };
      }
      for (const code of [
        'LABEL_CREATED',
        'LABEL_VERIFYING',
        'IN_TRANSIT',
        'PICKED_UP',
        'DELIVERED',
      ])
        await owner.standardShipmentStatus.upsert({
          where: { code },
          create: { code, name: code, isTerminal: code === 'DELIVERED' },
          update: {},
        });
      const f = await bookedFixture(
        { inventory, carrier, service, account },
        uncertain,
      );
      if (!uncertain)
        await owner.shipment.update({
          where: { id: f.shipment.id },
          data: { status: 'LABEL_CREATED', lastEventAt: null },
        });
      const trackingNumber = uncertain
        ? callbackTrackingNumber
        : f.shipment.trackingNumber;
      if (!trackingNumber) throw new Error('Missing synthetic tracking number');
      const admission = new CarrierWebhookService(
        app,
        new ConfigService({
          CARRIER_WEBHOOK_TOKEN_GHN: 'synthetic-ss1208-token',
        }),
        new CarrierWebhookSettingsService(
          app,
          new ConfigService({
            CARRIER_WEBHOOK_TOKEN_GHN: 'synthetic-ss1208-token',
          }),
        ),
      );
      const receive = (status: string, time: string) =>
        admission.receive({
          carrierCode: 'GHN',
          token: 'synthetic-ss1208-token',
          contentType: 'application/json',
          rawBody: Buffer.from(
            JSON.stringify({
              Type: 'switch_status',
              Status: status,
              OrderCode: trackingNumber,
              ClientOrderCode: f.shipment.bookingRef,
              Time: time,
            }),
          ),
        });
      return {
        ...f,
        callbackTrackingNumber: trackingNumber,
        receive,
        ingest: new TrackingIngestService(worker),
      };
    }
    it('SS-1208 tracking admits concurrent duplicates once and records late events without regressing delivered state', async () => {
      const f = await trackingFixture();
      const stockBefore = await owner.inventoryStock.findUniqueOrThrow({
        where: { id: f.stock.id },
      });
      const ledgerWhere = { tenantId, warehouseId: f.warehouse.id };
      const ledgerBefore = await owner.inventoryTransaction.findMany({
        where: ledgerWhere,
        orderBy: { id: 'asc' },
      });
      const receiptWhere = { trackingNumber: f.callbackTrackingNumber };
      await Promise.all([
        f.receive('transporting', '2026-11-07T02:00:00Z'),
        f.receive('transporting', '2026-11-07T02:00:00Z'),
      ]);
      expect(
        await owner.carrierWebhookReceipt.count({ where: receiptWhere }),
      ).toBe(1);
      const outcomes = await Promise.all([
        f.ingest.processOne(),
        f.ingest.processOne(),
      ]);
      expect(outcomes.filter((r) => r === 'APPLIED')).toHaveLength(1);
      expect(outcomes.filter((r) => r === 'IDLE')).toHaveLength(1);
      await f.receive('transporting', '2026-11-07T02:00:00Z');
      expect(await f.ingest.processOne()).toBe('IDLE');
      expect(
        await owner.carrierWebhookReceipt.count({ where: receiptWhere }),
      ).toBe(1);
      await f.receive('picked', '2026-11-07T01:00:00Z');
      expect(await f.ingest.processOne()).toBe('RECORDED');
      expect(
        await owner.trackingEvent.findFirstOrThrow({
          where: { shipmentId: f.shipment.id, eventCode: 'picked' },
        }),
      ).toMatchObject({ isApplied: false, ignoreReason: 'STALE_EVENT' });
      await f.receive('delivered', '2026-11-07T03:00:00Z');
      expect(await f.ingest.processOne()).toBe('APPLIED');
      await f.receive('transporting', '2026-11-07T04:00:00Z');
      expect(await f.ingest.processOne()).toBe('RECORDED');
      expect(
        await owner.trackingEvent.findFirstOrThrow({
          where: {
            shipmentId: f.shipment.id,
            eventTime: new Date('2026-11-07T04:00:00Z'),
          },
        }),
      ).toMatchObject({ isApplied: false, ignoreReason: 'INVALID_TRANSITION' });
      expect(
        await owner.shipment.findUniqueOrThrow({
          where: { id: f.shipment.id },
        }),
      ).toMatchObject({
        status: 'DELIVERED',
        lastEventAt: new Date('2026-11-07T03:00:00Z'),
      });
      expect(
        await owner.order.findUniqueOrThrow({ where: { id: f.order.id } }),
      ).toMatchObject({ status: 'DELIVERED' });
      expect(
        await owner.trackingEvent.count({
          where: { shipmentId: f.shipment.id },
        }),
      ).toBe(4);
      expect(
        await owner.trackingEvent.count({
          where: { shipmentId: f.shipment.id, isApplied: true },
        }),
      ).toBe(2);
      expect(
        await owner.outboxEvent.count({
          where: {
            aggregateId: f.shipment.id,
            type: 'shipment.status_changed',
          },
        }),
      ).toBe(2);
      expect(
        await owner.carrierWebhookReceipt.count({
          where: { ...receiptWhere, status: 'PROCESSED' },
        }),
      ).toBe(4);
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        }),
      ).toEqual(stockBefore);
      expect(
        await owner.inventoryTransaction.findMany({
          where: ledgerWhere,
          orderBy: { id: 'asc' },
        }),
      ).toEqual(ledgerBefore);
    });
    it('SS-1208 tracking rolls back apply and outbound effects together before retrying the durable receipt once', async () => {
      const f = await trackingFixture();
      await f.receive('transporting', '2026-11-07T02:00:00Z');
      const before = await owner.shipment.findUniqueOrThrow({
        where: { id: f.shipment.id },
      });
      const parentBefore = await owner.order.findUniqueOrThrow({
        where: { id: f.order.id },
      });
      await owner.$executeRawUnsafe(
        "CREATE FUNCTION ss1208_fail_tracking_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.type='shipment.status_changed' THEN RAISE EXCEPTION 'SS1208 injected tracking rollback'; END IF; RETURN NEW; END $$",
      );
      await owner.$executeRawUnsafe(
        'CREATE TRIGGER ss1208_fail_tracking_event BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION ss1208_fail_tracking_event()',
      );
      try {
        expect(await f.ingest.processOne()).toBe('FAILED');
      } finally {
        await owner.$executeRawUnsafe(
          'DROP TRIGGER ss1208_fail_tracking_event ON outbox_events',
        );
        await owner.$executeRawUnsafe(
          'DROP FUNCTION ss1208_fail_tracking_event()',
        );
      }
      expect(
        await owner.shipment.findUniqueOrThrow({
          where: { id: f.shipment.id },
        }),
      ).toEqual(before);
      expect(
        await owner.order.findUniqueOrThrow({ where: { id: f.order.id } }),
      ).toEqual(parentBefore);
      expect(
        await owner.trackingEvent.count({
          where: { shipmentId: f.shipment.id },
        }),
      ).toBe(0);
      expect(
        await owner.outboxEvent.count({
          where: {
            aggregateId: f.shipment.id,
            type: 'shipment.status_changed',
          },
        }),
      ).toBe(0);
      const receipt = await owner.carrierWebhookReceipt.findFirstOrThrow({
        where: { trackingNumber: f.callbackTrackingNumber },
      });
      expect(receipt).toMatchObject({
        status: 'RECEIVED',
        attempts: 1,
        lastError: 'TRACKING.INGEST_FAILED',
      });
      // Advance only this disposable receipt's retry schedule; no clock sleeps or production DB.
      await owner.carrierWebhookReceipt.update({
        where: { id: receipt.id },
        data: { availableAt: await databaseNow() },
      });
      expect(await f.ingest.processOne()).toBe('APPLIED');
      await f.receive('transporting', '2026-11-07T02:00:00Z');
      expect(await f.ingest.processOne()).toBe('IDLE');
      expect(
        await owner.trackingEvent.count({
          where: { shipmentId: f.shipment.id, isApplied: true },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: {
            aggregateId: f.shipment.id,
            type: 'shipment.status_changed',
          },
        }),
      ).toBe(1);
      expect(
        await owner.carrierWebhookReceipt.count({
          where: { trackingNumber: f.callbackTrackingNumber },
        }),
      ).toBe(1);
    });
    it.each([false, true])(
      'SS-1208 tracking defers callbacks during LABEL_VERIFYING and recovers by reference without create (tracking known=%s)',
      async (hasTracking) => {
        const f = await trackingFixture(hasTracking);
        const trackingNumber = f.callbackTrackingNumber;
        if (
          !trackingNumber ||
          !f.shipment.packingRecordId ||
          !f.shipment.bookingRef
        )
          throw new Error('Missing synthetic booking identity');
        const config = new ConfigService({
          CARRIER_ENVIRONMENT: 'SANDBOX',
          CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
          CREDENTIAL_ENCRYPTION_KEY_VERSION: 'test',
          REDIS_URL: process.env['ALLOCATION_TEST_REDIS_URL'],
        });
        const crypto = new CredentialCrypto(config);
        await owner.carrierAccount.update({
          where: { id: f.account.id },
          data: {
            encryptedCredentials: {
              ...crypto.encrypt({ apiToken: 'synthetic-only', shopId: '1' }),
            },
            keyVersion: 'test',
            pickupMapping: { shop_id: '1' },
          },
        });
        const stockBefore = await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        });
        const ledgerWhere = { tenantId, warehouseId: f.warehouse.id };
        const ledgerBefore = await owner.inventoryTransaction.findMany({
          where: ledgerWhere,
          orderBy: { id: 'asc' },
        });
        await f.receive('transporting', '2026-11-07T02:00:00Z');
        expect(await f.ingest.processOne()).toBe('DEFERRED');
        const receipt = await owner.carrierWebhookReceipt.findFirstOrThrow({
          where: { trackingNumber },
        });
        expect(receipt).toMatchObject({
          status: 'RECEIVED',
          attempts: 1,
          lastError: hasTracking
            ? 'TRACKING.SHIPMENT_NOT_TRACKABLE'
            : 'TRACKING.SHIPMENT_NOT_FOUND',
        });
        expect(
          await owner.trackingEvent.count({
            where: { shipmentId: f.shipment.id },
          }),
        ).toBe(0);
        const repository = new DispatchRepository(worker);
        // Observe the real DB confirmation; no mocked implementation or swallowed failure.
        const confirm = jest.spyOn(repository, 'confirm');
        const breaker = new RedisCarrierBreaker(config);
        const cache = new RatingCache(config);
        const create = jest.fn(async () => {
          throw new Error('Unexpected create during recovery');
        });
        const resolveBooking = jest
          .fn()
          .mockResolvedValueOnce({
            kind: 'UNRESOLVED',
            reason: 'SYNTHETIC_LOOKUP_UNAVAILABLE',
          })
          .mockResolvedValue({ kind: 'FOUND', trackingNumber });
        const label = jest.fn(async () =>
          Buffer.from('%PDF-1.4 synthetic recovery label'),
        );
        const savedLabels = new Map<string, Uint8Array>();
        const packedEvent = await owner.outboxEvent.findFirstOrThrow({
          where: {
            tenantId,
            aggregateId: f.shipment.packingRecordId,
            type: 'package.packed',
          },
        });
        const job = {
          tenantId,
          packageId: f.shipment.packingRecordId,
          eventId: packedEvent.id,
        };
        const dispatchDirectory = new DispatchCarrierDirectory(
          worker,
          crypto,
          new CarrierEndpointResolver(worker),
          config,
        );
        const dispatch = new DispatchService(
          repository,
          config,
          dispatchDirectory,
          new CarrierPricingService(
            config,
            dispatchDirectory,
            // No carrier network here: every connected account quotes one fixed API price.
            {
              quote: async () => ({
                quotedPriceVnd: 35000,
                deliveryDays: 2,
                isDeliverable: true,
                feeBreakdown: {},
              }),
            } as unknown as CarrierRateQuoteService,
            new DispatchRuleReader(worker),
            new RuleEngine(),
          ),
          breaker,
          {
            create,
            resolve: resolveBooking,
            label,
            lookup: async () => {
              throw new Error('Unexpected legacy lookup');
            },
            cancel: async () => {
              throw new Error('Unexpected cancellation');
            },
            track: async () => {
              throw new Error('Unexpected reverse tracking');
            },
          },
          {
            put: async (key: string, value: Uint8Array) => {
              savedLabels.set(key, value);
            },
            get: async (key: string) =>
              savedLabels.get(key) ?? new Uint8Array(),
          },
        );
        try {
          await dispatch.process(job);
          expect(
            await owner.shipment.findUniqueOrThrow({
              where: { id: f.shipment.id },
            }),
          ).toMatchObject({
            bookingState: 'UNKNOWN',
            status: 'LABEL_VERIFYING',
            active: true,
          });
          expect(create).not.toHaveBeenCalled();
          expect(label).not.toHaveBeenCalled();
          expect(
            await owner.shipment.count({
              where: { packingRecordId: job.packageId },
            }),
          ).toBe(1);
          await owner.shipment.update({
            where: { id: f.shipment.id },
            data: { nextAttemptAt: await databaseNow() },
          });
          await dispatch.process(job);
          expect(confirm).toHaveBeenCalledTimes(1);
          await expect(confirm.mock.results[0]?.value).resolves.toBeUndefined();
          const confirmed = await owner.shipment.findUniqueOrThrow({
            where: { id: f.shipment.id },
          });
          expect(confirmed).toMatchObject({
            bookingState: 'CONFIRMED',
            status: 'LABEL_CREATED',
            trackingNumber,
            active: true,
            failureCode: null,
          });
          expect(savedLabels.has(confirmed.labelUrl ?? '')).toBe(true);
          expect(resolveBooking).toHaveBeenCalledTimes(2);
          for (const call of resolveBooking.mock.calls)
            expect(call[1]).toBe(f.shipment.bookingRef);
          expect(create).not.toHaveBeenCalled();
          expect(label).toHaveBeenCalledTimes(1);
          await owner.carrierWebhookReceipt.update({
            where: { id: receipt.id },
            data: { availableAt: await databaseNow() },
          });
          expect(await f.ingest.processOne()).toBe('APPLIED');
          await f.receive('transporting', '2026-11-07T02:00:00Z');
          expect(await f.ingest.processOne()).toBe('IDLE');
          await dispatch.process(job);
          expect(create).not.toHaveBeenCalled();
          expect(resolveBooking).toHaveBeenCalledTimes(2);
          expect(
            await owner.shipment.findUniqueOrThrow({
              where: { id: f.shipment.id },
            }),
          ).toMatchObject({
            status: 'IN_TRANSIT',
            trackingNumber,
            bookingState: 'CONFIRMED',
          });
          expect(
            await owner.shipment.count({
              where: { packingRecordId: job.packageId },
            }),
          ).toBe(1);
          expect(
            await owner.trackingEvent.count({
              where: { shipmentId: f.shipment.id, isApplied: true },
            }),
          ).toBe(1);
          expect(
            await owner.outboxEvent.count({
              where: {
                aggregateId: f.shipment.id,
                type: 'shipment.status_changed',
              },
            }),
          ).toBe(1);
          expect(
            await owner.billableEvent.count({
              where: {
                tenantId,
                refType: 'PACKING_RECORD',
                refId: job.packageId,
                feeType: 'FREIGHT',
              },
            }),
          ).toBe(1);
          expect(
            await owner.inventoryStock.findUniqueOrThrow({
              where: { id: f.stock.id },
            }),
          ).toEqual(stockBefore);
          expect(
            await owner.inventoryTransaction.findMany({
              where: ledgerWhere,
              orderBy: { id: 'asc' },
            }),
          ).toEqual(ledgerBefore);
        } finally {
          await breaker.onModuleDestroy();
          cache.onModuleDestroy();
        }
      },
    );
    it.each(['CORRECTION', 'REDISPATCH'] as const)(
      'SS-1208 rejects %s when any fulfillment child exists without changing parent or effects',
      async (action) => {
        const f = await fixture();
        const created = await f.order(1);
        const invalid = await owner.order.update({
          where: { id: created.id },
          data: { status: 'FAILED', holdReason: 'VALIDATION_FAILED' },
        });
        await owner.fulfillmentOrder.create({
          data: {
            tenantId,
            parentOrderId: created.id,
            warehouseId: f.warehouse.id,
            sequenceNo: 1,
            codAmount: '0',
            chargeableWeightG: 10,
            status: 'CREATED',
          },
        });
        const lifecycle = new OrderLifecycleService(app, {
          get: async () => [
            { code: '01', type: 'PROVINCE', parentCode: null },
            { code: '00001', type: 'WARD', parentCode: '01' },
          ],
        } as unknown as OrderAddressDirectory);
        const before = await owner.order.findUniqueOrThrow({
          where: { id: created.id },
        });
        await expect(
          lifecycle.transition(
            sellerContext('orders.update'),
            created.id,
            invalid.version,
            action,
            action === 'CORRECTION'
              ? {
                  expectedVersion: invalid.version,
                  recipientName: 'Must not persist',
                  recipientPhone: '0900000001',
                  recipientAddress: 'Must not persist address',
                  toProvinceCode: '01',
                  toWardCode: '00001',
                }
              : undefined,
          ),
        ).rejects.toMatchObject({ code: 'ORDERS.EXECUTION_EXISTS' });
        expect(
          await owner.order.findUniqueOrThrow({ where: { id: created.id } }),
        ).toEqual(before);
        expect(
          await owner.orderStatusHistory.count({
            where: { orderId: created.id },
          }),
        ).toBe(0);
        expect(
          await owner.outboxEvent.count({ where: { aggregateId: created.id } }),
        ).toBe(0);
        expect(
          await owner.fulfillmentOrder.count({
            where: { parentOrderId: created.id },
          }),
        ).toBe(1);
        expect(
          await owner.inventoryReservation.count({
            where: { fulfillmentOrder: { parentOrderId: created.id } },
          }),
        ).toBe(0);
      },
    );
    it.each(['CORRECTION', 'REDISPATCH'] as const)(
      'SS-1208 serializes %s against cancellation using the same parent version',
      async (action) => {
        const f = await fixture();
        const created = await f.order(1);
        const invalid = await owner.order.update({
          where: { id: created.id },
          data: { status: 'FAILED', holdReason: 'VALIDATION_FAILED' },
        });
        const lifecycle = new OrderLifecycleService(app, {
          get: async () => [
            { code: '01', type: 'PROVINCE', parentCode: null },
            { code: '00001', type: 'WARD', parentCode: '01' },
          ],
        } as unknown as OrderAddressDirectory);
        const cancellation = new OrderCancellationService(
          app,
          appModule.get(InventoryFacade),
          {} as DispatchCarrierDirectory,
          {} as CarrierBookingClient,
        );
        const results = await Promise.allSettled([
          lifecycle.transition(
            sellerContext('orders.update'),
            created.id,
            invalid.version,
            action,
            action === 'CORRECTION'
              ? {
                  expectedVersion: invalid.version,
                  recipientName: 'Concurrent correction',
                  recipientPhone: '0900000001',
                  recipientAddress: 'Concurrent correction address',
                  toProvinceCode: '01',
                  toWardCode: '00001',
                }
              : undefined,
          ),
          cancellation.request(
            sellerContext('order_cancel.create'),
            created.id,
            {
              operationId: randomUUID(),
              expectedVersion: invalid.version,
              reason: 'Synthetic SS-1208 cancellation race',
            },
          ),
        ]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const rejected = results.filter((r) => r.status === 'rejected');
        expect(rejected).toHaveLength(1);
        expect(rejected[0]).toMatchObject({
          reason: { code: 'ORDERS.STALE_VERSION' },
        });
        const final = await owner.order.findUniqueOrThrow({
          where: { id: created.id },
        });
        expect(final.version).toBe(invalid.version + 1);
        const lifecycleWon = results[0]?.status === 'fulfilled';
        expect(final.holdReason).toBe(
          lifecycleWon
            ? action === 'CORRECTION'
              ? 'VALIDATION_FAILED'
              : null
            : 'CANCEL_PENDING',
        );
        expect(final.status).toBe(
          lifecycleWon && action === 'REDISPATCH' ? 'RECEIVED' : 'FAILED',
        );
        expect(final.recipientName).toBe(
          lifecycleWon && action === 'CORRECTION'
            ? 'Concurrent correction'
            : invalid.recipientName,
        );
        expect(
          await owner.orderStatusHistory.count({
            where: { orderId: created.id },
          }),
        ).toBe(lifecycleWon ? 1 : 0);
        expect(
          await owner.outboxEvent.count({
            where: { aggregateId: created.id, type: 'order.received' },
          }),
        ).toBe(lifecycleWon && action === 'REDISPATCH' ? 1 : 0);
        expect(
          await owner.outboxEvent.count({
            where: {
              aggregateId: created.id,
              type: 'order.cancellation_requested',
            },
          }),
        ).toBe(lifecycleWon ? 0 : 1);
        expect(
          await owner.fulfillmentOrder.count({
            where: { parentOrderId: created.id },
          }),
        ).toBe(0);
        expect(
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          }),
        ).toMatchObject({ onHandQty: 4, reservedQty: 0 });
      },
    );
    it.each(['CORRECTION', 'REDISPATCH'] as const)(
      'SS-1208 rejects stale %s while real normalization and allocation create fulfillment',
      async (action) => {
        const f = await fixture();
        const created = await f.order(1);
        const invalid = await owner.order.update({
          where: { id: created.id },
          data: {
            status: 'FAILED',
            holdReason: 'VALIDATION_FAILED',
            codAmount: '0',
          },
        });
        const directory = {
          get: async () => [
            { code: '01', type: 'PROVINCE', parentCode: null },
            { code: '00001', type: 'WARD', parentCode: '01' },
          ],
        } as unknown as OrderAddressDirectory;
        const lifecycle = new OrderLifecycleService(app, directory);
        const normalizer = new OrderNormalizerService(worker, directory);
        await lifecycle.transition(
          sellerContext('orders.update'),
          created.id,
          invalid.version,
          'REDISPATCH',
        );
        const received = await owner.outboxEvent.findFirstOrThrow({
          where: { aggregateId: created.id, type: 'order.received' },
        });
        const results = await Promise.allSettled([
          (async () => {
            await normalizer.normalize({
              tenantId,
              orderId: created.id,
              eventId: received.id,
            });
            await Promise.all([
              allocation.allocate(tenantId, created.id),
              allocation.allocate(tenantId, created.id),
            ]);
          })(),
          lifecycle.transition(
            sellerContext('orders.update'),
            created.id,
            invalid.version,
            action,
            action === 'CORRECTION'
              ? {
                  expectedVersion: invalid.version,
                  recipientName: 'Stale must not persist',
                  recipientPhone: '0900000001',
                  recipientAddress: 'Stale must not persist address',
                  toProvinceCode: '01',
                  toWardCode: '00001',
                }
              : undefined,
          ),
        ]);
        expect(results[0]).toMatchObject({ status: 'fulfilled' });
        expect(results[1]).toMatchObject({
          status: 'rejected',
          reason: { code: 'ORDERS.STALE_VERSION' },
        });
        expect(
          await owner.order.findUniqueOrThrow({ where: { id: created.id } }),
        ).toMatchObject({
          status: 'ALLOCATED',
          holdReason: null,
          recipientName: invalid.recipientName,
          recipientAddress: invalid.recipientAddress,
        });
        expect(
          await owner.fulfillmentOrder.count({
            where: { parentOrderId: created.id },
          }),
        ).toBe(1);
        expect(
          await owner.inventoryReservation.count({
            where: { fulfillmentOrder: { parentOrderId: created.id } },
          }),
        ).toBe(1);
        expect(
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          }),
        ).toMatchObject({ onHandQty: 4, reservedQty: 1 });
        for (const type of [
          'order.received',
          'order.validated',
          'order.allocated',
        ])
          expect(
            await owner.outboxEvent.count({
              where: { aggregateId: created.id, type },
            }),
          ).toBe(1);
        expect(
          await owner.orderStatusHistory.count({
            where: { orderId: created.id, reason: 'CORRECTION' },
          }),
        ).toBe(0);
      },
    );
    it('Sprint6 corrects only validation failures and redispatches the same parent once', async () => {
      const f = await fixture(),
        order = await f.order(1);
      const invalid = await owner.order.update({
        where: { id: order.id },
        data: { status: 'FAILED', holdReason: 'VALIDATION_FAILED' },
      });
      const lifecycle = new OrderLifecycleService(app, {
        get: async () => [
          { code: '01', type: 'PROVINCE', parentCode: null },
          { code: '00001', type: 'WARD', parentCode: '01' },
        ],
      } as unknown as OrderAddressDirectory);
      const correction = {
        expectedVersion: invalid.version,
        recipientName: 'Corrected recipient',
        recipientPhone: '0900000001',
        recipientAddress: 'Corrected address',
        toProvinceCode: '01',
        toWardCode: '00001',
      };
      const corrected = await lifecycle.transition(
        sellerContext('orders.update'),
        order.id,
        invalid.version,
        'CORRECTION',
        correction,
      );
      expect(corrected).toMatchObject({
        id: order.id,
        status: 'FAILED',
        version: invalid.version + 1,
      });
      await expect(
        lifecycle.transition(
          sellerContext('orders.update'),
          order.id,
          invalid.version,
          'REDISPATCH',
        ),
      ).rejects.toMatchObject({ code: 'ORDERS.STALE_VERSION' });
      const resumed = await lifecycle.transition(
        sellerContext('orders.update'),
        order.id,
        corrected.version,
        'REDISPATCH',
      );
      expect(resumed).toMatchObject({ id: order.id, status: 'RECEIVED' });
      await expect(
        lifecycle.transition(
          sellerContext('orders.update'),
          order.id,
          resumed.version,
          'CORRECTION',
          correction,
        ),
      ).rejects.toMatchObject({ code: 'ORDERS.INVALID_STATE' });
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: order.id, type: 'order.received' },
        }),
      ).toBe(1);
      expect(
        await owner.fulfillmentOrder.count({
          where: { parentOrderId: order.id },
        }),
      ).toBe(0);
    });
    it.each(['STANDARD', 'CUSTOM'] as const)(
      'requires the correct acceptance path for an ACCEPTED %s contract',
      async (contractKind) => {
        const f = await fixture(6);
        const seller = await owner.tenant.findUniqueOrThrow({
          where: { id: tenantId },
        });
        if (!seller.currentContractId) throw new Error('Missing contract');
        const original = await owner.sellerContract.findUniqueOrThrow({
          where: { id: seller.currentContractId },
        });
        const accepted = await owner.sellerContract.create({
          data: {
            ...original,
            id: randomUUID(),
            contractKind,
            status: 'ACCEPTED',
            acceptedByUserId: sellerOwner,
            acceptedAt: await databaseNow(),
            asnWarehouseSelection: Prisma.DbNull,
          },
        });
        const sales = await f.order(1),
          withdrawal = await f.order(1),
          suspendedWithdrawal = await f.order(1),
          suspendedSales = await f.order(1);
        for (const order of [withdrawal, suspendedWithdrawal])
          await owner.order.update({
            where: { id: order.id },
            data: {
              kind: 'WITHDRAWAL',
              requestedWarehouseId: f.warehouse.id,
              requestedLotId: f.lot.id,
              codAmount: 0,
              customerShippingFee: 0,
              shippingFeePayer: 'SENDER',
            },
          });
        try {
          await owner.tenant.update({
            where: { id: tenantId },
            data: { currentContractId: accepted.id },
          });
          const [intake] = await app.withOrcaContext(
            {
              actorScope: 'TENANT',
              tenantId,
              sellerUserId: sellerOwner,
              action: 'withdrawal.create',
            },
            (tx) =>
              tx.$queryRaw<
                { eligible: boolean }[]
              >`SELECT public.orca_withdrawal_eligible(${tenantId}::uuid) AS eligible`,
          );
          expect(intake?.eligible).toBe(contractKind === 'STANDARD');
          await allocation.allocate(tenantId, sales.id);
          await allocation.allocate(tenantId, sales.id);
          await allocation.allocate(tenantId, withdrawal.id);
          await owner.tenant.update({
            where: { id: tenantId },
            data: { serviceStatus: 'SUSPENDED' },
          });
          await allocation.allocate(tenantId, suspendedWithdrawal.id);
          await allocation.allocate(tenantId, suspendedSales.id);
          for (const order of [sales, withdrawal, suspendedWithdrawal]) {
            expect(
              await owner.fulfillmentOrder.count({
                where: { parentOrderId: order.id },
              }),
            ).toBe(contractKind === 'STANDARD' ? 1 : 0);
          }
          expect(
            await owner.fulfillmentOrder.count({
              where: { parentOrderId: suspendedSales.id },
            }),
          ).toBe(0);
          expect(
            (
              await owner.order.findUniqueOrThrow({
                where: { id: suspendedSales.id },
              })
            ).status,
          ).toBe('VALIDATED');
        } finally {
          await owner.tenant.update({
            where: { id: tenantId },
            data: { currentContractId: original.id, serviceStatus: 'ACTIVE' },
          });
        }
      },
    );
    it('QA bounds the withdrawal stock projection and rejects foreign seller or wrong actor/action', async () => {
      const f = await fixture(4);
      const scope = {
        actorScope: 'TENANT' as const,
        sellerUserId: sellerOwner,
        tenantId,
        action: 'withdrawal.create' as const,
      };
      const read = (seller: string, context: OrcaRlsContext = scope) =>
        app.withOrcaContext(
          context,
          (tx) =>
            tx.$queryRaw<
              {
                warehouseId: string;
                productId: string;
                lotId: string;
                availableQty: number;
              }[]
            >`SELECT * FROM public.orca_withdrawal_choices(${seller}::uuid,${f.warehouse.id}::uuid,${f.product.id}::uuid,${f.lot.id}::uuid,NULL,NULL,NULL)`,
        );
      const rows = await read(tenantId);
      expect(rows).toEqual([
        expect.objectContaining({
          warehouseId: f.warehouse.id,
          productId: f.product.id,
          lotId: f.lot.id,
          availableQty: 4,
        }),
      ]);
      expect(JSON.stringify(rows)).not.toMatch(
        /codAmount|recipientPhone|signedAmount|apiToken/,
      );
      await expect(read(randomUUID())).rejects.toMatchObject({ code: 'P2010' });
      await expect(
        read(tenantId, { ...scope, action: 'orders.read' }),
      ).rejects.toMatchObject({ code: 'P2010' });
      await expect(
        app.withOrcaContext(
          f.context(staff, 'execution.read'),
          (tx) =>
            tx.$queryRaw`SELECT * FROM public.orca_withdrawal_choices(${tenantId}::uuid,NULL,NULL,NULL,NULL,NULL,NULL)`,
        ),
      ).rejects.toMatchObject({ code: 'P2010' });
    });
    it('QA pages more than 200 withdrawal lots without duplicates or lost available quantity', async () => {
      const f = await fixture(4),
        lotIds = Array.from({ length: 204 }, () => randomUUID());
      try {
        await owner.productLot.createMany({
          data: lotIds.map((id) => ({
            id,
            tenantId,
            productId: f.product.id,
            lotCode: id,
            firstReceivedAt: new Date('2026-01-01'),
            status: 'SELLABLE' as const,
          })),
        });
        await owner.inventoryStock.createMany({
          data: lotIds.map((lotId) => ({
            id: randomUUID(),
            tenantId,
            warehouseId: f.warehouse.id,
            productId: f.product.id,
            lotId,
            binId: f.bin.id,
            onHandQty: 1,
            stockState: 'SELLABLE' as const,
            unitWeightG: 10,
            unitVolumeM3: '0.000001',
          })),
        });
        const service = new SellerWithdrawalService(app, {
          get: async () => [],
        } as unknown as OrderAddressDirectory);
        const context = {
          actorScope: 'TENANT' as const,
          sellerUserId: sellerOwner,
          tenantId,
          action: 'withdrawal.create' as const,
        };
        let cursor: string | undefined;
        const choices: { lotId: string; availableQty: number }[] = [];
        for (let i = 0; i < 5; i++) {
          const page = await service.options(context, cursor);
          expect(page.items.length).toBeLessThanOrEqual(200);
          choices.push(
            ...page.items.filter((row) => row.productId === f.product.id),
          );
          if (!page.nextCursor) break;
          cursor = page.nextCursor;
        }
        expect(choices).toHaveLength(205);
        expect(new Set(choices.map((row) => row.lotId)).size).toBe(205);
        expect(choices.reduce((sum, row) => sum + row.availableQty, 0)).toBe(
          208,
        );
      } finally {
        // Do not leave the bulk pagination fixture in later allocation scenarios.
        await owner.inventoryStock.deleteMany({
          where: { tenantId, lotId: { in: lotIds } },
        });
        await owner.productLot.deleteMany({
          where: { tenantId, id: { in: lotIds } },
        });
      }
    });
    it('uses restricted worker credentials', async () =>
      expect(
        await worker.$queryRaw`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`,
      ).toEqual([{ rolsuper: false, rolbypassrls: false }]));
    it('allocates the nearest feasible warehouse once under duplicate delivery', async () => {
      const f = await fixture(),
        order = await f.order();
      await Promise.all([
        allocation.allocate(tenantId, order.id),
        allocation.allocate(tenantId, order.id),
      ]);
      expect(
        await owner.fulfillmentOrder.findMany({
          where: { parentOrderId: order.id },
          select: { warehouseId: true, codAmount: true, status: true },
        }),
      ).toEqual([
        {
          warehouseId: f.warehouse.id,
          codAmount: expect.objectContaining({}),
          status: 'STOCK_RESERVED',
        },
      ]);
      const parcel = await owner.fulfillmentOrder.findFirstOrThrow({
        where: { parentOrderId: order.id },
      });
      expect(parcel.codAmount.toString()).toBe('230000');
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).reservedQty,
      ).toBe(2);
    });
    it('leaves zero partial holds on insufficient stock and cancelled retry', async () => {
      const f = await fixture(1),
        order = await f.order(2);
      await allocation.allocate(tenantId, order.id);
      expect(
        (await owner.order.findUniqueOrThrow({ where: { id: order.id } }))
          .status,
      ).toBe('BACKORDER');
      expect(
        await owner.fulfillmentOrder.count({
          where: { parentOrderId: order.id },
        }),
      ).toBe(0);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).reservedQty,
      ).toBe(0);
      await owner.order.update({
        where: { id: order.id },
        data: { status: 'CANCELLED' },
      });
      await allocation.allocate(tenantId, order.id);
      expect(
        await owner.fulfillmentOrder.count({
          where: { parentOrderId: order.id },
        }),
      ).toBe(0);
    });
    it('allows only one winner for the last unit', async () => {
      const f = await fixture(1),
        a = await f.order(1),
        b = await f.order(1);
      await Promise.all([
        allocation.allocate(tenantId, a.id),
        allocation.allocate(tenantId, b.id),
      ]);
      const rows = await owner.order.findMany({
        where: { id: { in: [a.id, b.id] } },
        select: { status: true },
      });
      expect(rows.map((r) => r.status).sort()).toEqual([
        'ALLOCATED',
        'BACKORDER',
      ]);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).reservedQty,
      ).toBe(1);
    });
    it('serves the read-only manager backlog from real allocated fulfillment rows', async () => {
      const f = await fixture(),
        order = await f.order();
      await allocation.allocate(tenantId, order.id);

      const result = await picking.backlog(
        f.context(manager, 'execution.read'),
      );

      expect(result.lines).toEqual([
        expect.objectContaining({
          orderCode: order.externalOrderCode,
          parcelNo: 1,
          sku: f.product.sku,
          binCode: f.bin.code,
          lotCode: f.lot.lotCode,
          remainingQty: 2,
          eligibility: 'READY',
        }),
      ]);
      expect(result.pageTotals).toEqual({
        lines: 1,
        readyLines: 1,
        blockedLines: 0,
      });
      const outOfScopeCodes = await app.withOrcaContext(
        f.context(manager, 'execution.read'),
        (tx) =>
          tx.$queryRaw<{ parentOrderId: string; externalOrderCode: string }[]>`
            SELECT parent_order_id AS "parentOrderId", external_order_code AS "externalOrderCode"
            FROM public.orca_pick_order_codes(${randomUUID()}::uuid, ${[order.id]}::uuid[])`,
      );
      expect(outOfScopeCodes).toEqual([]);
    });
    it('blocks wrong-lot scans, replays a correct partial pick and preserves picked stock on shortage', async () => {
      const f = await fixture(),
        order = await f.order();
      await allocation.allocate(tenantId, order.id);
      const waveResult = await picking.createWave(
        {
          clientScanId: randomUUID(),
          assigneeId: staff,
          cutoffAt: (await databaseNow()).toISOString(),
        },
        f.context(manager, 'execution.create'),
      );
      if (
        !waveResult ||
        typeof waveResult !== 'object' ||
        Array.isArray(waveResult) ||
        typeof waveResult['waveId'] !== 'string'
      )
        throw new Error('Missing wave result');
      const detail = await picking.lines(
          waveResult['waveId'],
          f.context(staff, 'execution.read'),
        ),
        line = detail.lines[0];
      if (!line) throw new Error('Missing pick line');
      const input = {
        clientScanId: randomUUID(),
        expectedVersion: line.version,
        binScan: line.binCode,
        skuScan: line.sku,
        lotScan: line.lotCode,
        qty: 1,
      };
      await expect(
        picking.confirm(
          line.id,
          { ...input, lotScan: 'WRONG' },
          f.context(staff, 'inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'PICK.WRONG_LOT' });
      const eligibility = await app.withOrcaContext(
        f.context(staff, 'inventory.update'),
        async (tx) => ({
          stocks: await tx.inventoryStock.count({ where: { id: f.stock.id } }),
          products: await tx.product.count({ where: { id: f.product.id } }),
          lots: await tx.productLot.count({ where: { id: f.lot.id } }),
          bins: await tx.binLocation.count({ where: { id: f.bin.id } }),
          zones: await tx.warehouseZone.count({ where: { id: f.zone.id } }),
          warehouses: await tx.warehouse.count({
            where: { id: f.warehouse.id },
          }),
          productLocks:
            await tx.$queryRaw`SELECT id FROM products WHERE id=${f.product.id}::uuid FOR SHARE`,
          lotLocks:
            await tx.$queryRaw`SELECT id FROM product_lots WHERE id=${f.lot.id}::uuid FOR SHARE`,
          source:
            await tx.$queryRaw`SELECT p.track_expiry,s.position_kind,s.stock_state,l.status AS lot_status,w.status AS warehouse_status,b.is_active AS bin_active,z.is_active AS zone_active,z.zone_type,r.reallocation_required_at FROM inventory_stocks s JOIN products p ON p.id=s.product_id JOIN product_lots l ON l.id=s.lot_id JOIN warehouses w ON w.id=s.warehouse_id JOIN bin_locations b ON b.id=s.bin_id JOIN warehouse_zones z ON z.id=b.zone_id JOIN inventory_reservations r ON r.stock_id=s.id WHERE s.id=${f.stock.id}::uuid`,
        }),
      );
      expect(eligibility).toMatchObject({
        stocks: 1,
        products: 1,
        lots: 1,
        bins: 1,
        zones: 1,
        warehouses: 1,
        productLocks: [{ id: f.product.id }],
        lotLocks: [{ id: f.lot.id }],
        source: [
          {
            track_expiry: false,
            position_kind: 'LOT_BIN',
            stock_state: 'SELLABLE',
            lot_status: 'SELLABLE',
            warehouse_status: 'ACTIVE',
            bin_active: true,
            zone_active: true,
            zone_type: 'STORAGE',
            reallocation_required_at: null,
          },
        ],
      });
      const first = await picking.confirm(
        line.id,
        input,
        f.context(staff, 'inventory.update'),
      );
      expect(
        await picking.confirm(
          line.id,
          input,
          f.context(staff, 'inventory.update'),
        ),
      ).toEqual(first);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(3);
      await expect(
        picking.confirm(
          line.id,
          { ...input, qty: 2 },
          f.context(staff, 'inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'PICK.IDEMPOTENCY_CONFLICT' });
      const current = (
        await picking.lines(detail.id, f.context(staff, 'execution.read'))
      ).lines[0];
      if (!current) throw new Error('Missing current line');
      await picking.short(
        line.id,
        {
          clientScanId: randomUUID(),
          expectedVersion: current.version,
          observedQty: 0,
          reason: 'Synthetic physical shortage',
          evidenceKey: `tenants/${tenantId}/warehouses/${f.warehouse.id}/pick-lines/${line.id}/${staff}/${randomUUID()}-68-${'a'.repeat(64)}.png`,
        },
        f.context(staff, 'inventory.update'),
      );
      const stock = await owner.inventoryStock.findUniqueOrThrow({
        where: { id: f.stock.id },
      });
      expect(stock.onHandQty).toBe(3);
      expect(stock.reservedQty).toBe(1);
      const view = await picking.lines(
        detail.id,
        f.context(staff, 'execution.read'),
      );
      expect(view.lines[0]?.shortage).not.toBeNull();
      expect(JSON.stringify(view)).not.toMatch(
        /codAmount|unitPrice|expectedQty|recipientPhone/,
      );
      const shortId = view.lines[0]?.shortage?.id;
      if (!shortId) throw new Error('Shortage evidence missing');
      await expect(
        picking.replace(
          shortId,
          { clientScanId: randomUUID(), reason: 'No available alternative' },
          f.context(manager, 'execution.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.INSUFFICIENT_STOCK' });
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).reservedQty,
      ).toBe(1);
      const alternateBin = await owner.binLocation.create({
        data: {
          id: randomUUID(),
          warehouseId: f.warehouse.id,
          zoneId: f.zone.id,
          code: randomUUID(),
          barcode: randomUUID(),
          maxWeightG: 100000n,
          maxVolumeM3: '10',
          isActive: true,
        },
      });
      const alternateLot = await owner.productLot.create({
        data: {
          id: randomUUID(),
          tenantId,
          productId: f.product.id,
          lotCode: randomUUID(),
          firstReceivedAt: new Date(),
          status: 'SELLABLE',
        },
      });
      const alternateStock = await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId: f.warehouse.id,
          productId: f.product.id,
          lotId: alternateLot.id,
          binId: alternateBin.id,
          onHandQty: 1,
          stockState: 'SELLABLE',
          unitWeightG: 10,
          unitVolumeM3: '0.000001',
        },
      });
      const replacement = {
        clientScanId: randomUUID(),
        reason: 'Manager verifies eligible alternative',
      };
      await expect(
        picking.replace(
          shortId,
          replacement,
          f.context(staff, 'execution.update'),
        ),
      ).rejects.toMatchObject({ code: 'PICK.FORBIDDEN' });
      await picking.replace(
        shortId,
        replacement,
        f.context(manager, 'execution.update'),
      );
      await picking.replace(
        shortId,
        replacement,
        f.context(manager, 'execution.update'),
      );
      const replacementView = await picking.lines(
          detail.id,
          f.context(staff, 'execution.read'),
        ),
        replacementLine = replacementView.lines.find(
          (l) => l.remainingQty === 1,
        );
      if (!replacementLine) throw new Error('Replacement line missing');
      await picking.confirm(
        replacementLine.id,
        {
          clientScanId: randomUUID(),
          expectedVersion: replacementLine.version,
          binScan: replacementLine.binCode,
          skuScan: replacementLine.sku,
          lotScan: replacementLine.lotCode,
          qty: 1,
        },
        f.context(staff, 'inventory.update'),
      );
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(3);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: alternateStock.id },
          })
        ).onHandQty,
      ).toBe(0);
      expect(
        await owner.pickConfirmation.count({
          where: { tenantId, substitutionApprovalRef: shortId },
        }),
      ).toBe(1);
      expect(
        (await owner.pickWave.findUniqueOrThrow({ where: { id: detail.id } }))
          .status,
      ).toBe('COMPLETED');
      const explanation = await app.withOrcaContext(
        {
          actorScope: 'TENANT',
          sellerUserId: sellerOwner,
          tenantId,
          action: 'orders.read',
        },
        (tx) =>
          tx.$queryRaw<
            { lots: { lotCode: string; qty: number }[] }[]
          >`SELECT * FROM public.orca_order_allocation(${order.id}::uuid)`,
      );
      expect(explanation[0]?.lots).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ lotCode: f.lot.lotCode, qty: 1 }),
          expect.objectContaining({ lotCode: alternateLot.lotCode, qty: 1 }),
        ]),
      );
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: order.id, type: 'order.pick_completed' },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: order.id, type: 'billing.service_requested' },
        }),
      ).toBe(0);
      for (let attempt = 0; attempt < 2; attempt++)
        await worker.withSystemJobContext(
          'allocation_relay',
          'outbox.read',
          (tx) => tx.$executeRaw`SELECT public.orca_pick_billing_relay()`,
        );
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: order.id, type: 'billing.service_requested' },
        }),
      ).toBe(1);
    });
    it('creates a durable q.pick.wave request and replays duplicate worker deliveries', async () => {
      const f = await fixture(),
        order = await f.order();
      await allocation.allocate(tenantId, order.id);
      const input = {
        clientScanId: randomUUID(),
        assigneeId: staff,
        cutoffAt: (await databaseNow()).toISOString(),
      };
      const accepted = await waveRequests.request(
        input,
        f.context(manager, 'execution.create'),
      );
      expect(accepted.status).toBe('PROCESSING');
      expect(accepted.waveId).toBeNull();
      expect(
        await waveRequests.request(
          input,
          f.context(manager, 'execution.create'),
        ),
      ).toEqual(accepted);
      await Promise.all([
        workerWaves.process(accepted.requestId),
        workerWaves.process(accepted.requestId),
      ]);
      const completed = await waveRequests.status(
        accepted.requestId,
        f.context(manager, 'execution.read'),
      );
      expect(completed).toMatchObject({
        status: 'COMPLETED',
        waveId: expect.any(String),
      });
      const persisted = await owner.pickWave.findMany({
        where: { warehouseId: f.warehouse.id },
      });
      const wave = persisted[0];
      expect(persisted).toHaveLength(1);
      if (!wave) throw new Error('Missing persisted pick wave');
      const localDate = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
        .format(wave.createdAt)
        .replaceAll('-', '');
      const displayCode = `PICK-${f.warehouse.code.toUpperCase()}-${localDate}-001`;
      expect(wave).toMatchObject({
        id: completed.waveId,
        waveCode: `PICK-${accepted.requestId}`,
        displayCode,
      });
      const read = f.context(staff, 'execution.read');
      expect(
        (await picking.list(read, undefined, true)).items[0],
      ).toMatchObject({
        id: wave.id,
        displayCode,
      });
      await expect(
        picking.lines(wave.id, read, undefined, true, true),
      ).resolves.toMatchObject({ id: wave.id, displayCode });
      expect((await picking.list(read)).items[0]).not.toHaveProperty(
        'displayCode',
      );
    });
    it('allocates wave references by local creation day under concurrent inserts and past 999', async () => {
      const f = await fixture();
      const cutoffAt = await databaseNow();
      const create = async (createdAt: string) => {
        const request = await waveRequests.request(
          {
            clientScanId: randomUUID(),
            assigneeId: staff,
            cutoffAt: cutoffAt.toISOString(),
          },
          f.context(manager, 'execution.create'),
        );
        return worker.withSystemJobContext(
          'pick_wave',
          'execution.create',
          async (tx) => {
            const wave = await tx.pickWave.create({
              data: {
                warehouseId: f.warehouse.id,
                waveCode: `PICK-${request.requestId}`,
                cutoffAt,
                createdAt: new Date(createdAt),
                status: 'ASSIGNED',
                assignedToPlatformUserId: staff,
                createdByPlatformUserId: manager,
              },
            });
            await tx.$executeRaw`SELECT public.orca_pick_wave_finish(${request.requestId}::uuid,${wave.id}::uuid,NULL::text)`;
            return wave.displayCode;
          },
          { jobId: request.requestId },
        );
      };
      const warehouseCode = f.warehouse.code.toUpperCase();

      expect(await create('2026-11-29T16:59:59.000Z')).toBe(
        `PICK-${warehouseCode}-20261129-001`,
      );
      const concurrent = await Promise.all([
        create('2026-11-29T17:00:00.000Z'),
        create('2026-11-29T17:00:00.000Z'),
      ]);
      expect(concurrent.sort()).toEqual([
        `PICK-${warehouseCode}-20261130-001`,
        `PICK-${warehouseCode}-20261130-002`,
      ]);
      await owner.pickWaveDailyCounter.update({
        where: {
          warehouseCode_waveDate: {
            warehouseCode,
            waveDate: new Date('2026-11-30'),
          },
        },
        data: { lastNumber: 999n },
      });
      expect(await create('2026-11-29T17:00:01.000Z')).toBe(
        `PICK-${warehouseCode}-20261130-1000`,
      );
    });
    it('rechecks committed restock events, preserves cancelled orders and reminds without cancelling', async () => {
      const f = await fixture(0),
        waiting = await f.order(),
        cancelled = await f.order();
      await allocation.allocate(tenantId, waiting.id);
      await allocation.allocate(tenantId, cancelled.id);
      await owner.order.update({
        where: { id: cancelled.id },
        data: { status: 'CANCELLED' },
      });
      await owner.order.update({
        where: { id: waiting.id },
        data: { backorderSince: new Date(Date.now() - 8 * 86400000) },
      });
      for (let attempt = 0; attempt < 2; attempt++)
        await worker.withSystemJobContext(
          'allocation_relay',
          'outbox.read',
          (tx) => tx.$executeRaw`SELECT public.orca_backorder_reminders()`,
        );
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: waiting.id, type: 'order.backorder_reminder' },
        }),
      ).toBe(1);
      expect(
        (await owner.order.findUniqueOrThrow({ where: { id: waiting.id } }))
          .status,
      ).toBe('BACKORDER');
      const reminderContext = {
        actorScope: 'TENANT' as const,
        sellerUserId: sellerOwner,
        tenantId,
        action: 'orders.read' as const,
      };
      expect(
        await app.withOrcaContext(
          reminderContext,
          (tx) =>
            tx.$queryRaw`SELECT public.orca_order_backorder_reminder(${waiting.id}::uuid) AS reminder`,
        ),
      ).toEqual([{ reminder: true }]);
      expect(
        await app.withOrcaContext(
          {
            actorScope: 'TENANT',
            sellerUserId: '00000200-0000-0000-0000-000000000003',
            tenantId: '00000100-0000-0000-0000-000000000002',
            action: 'orders.read',
          },
          (tx) =>
            tx.$queryRaw`SELECT public.orca_order_backorder_reminder(${waiting.id}::uuid) AS reminder`,
        ),
      ).toEqual([{ reminder: false }]);
      await owner.inventoryStock.update({
        where: { id: f.stock.id },
        data: { onHandQty: 2, version: { increment: 1 } },
      });
      const event = await owner.outboxEvent.create({
        data: {
          id: randomUUID(),
          tenantId,
          aggregateType: 'inventory',
          aggregateId: f.stock.id,
          type: 'inventory.move_committed',
          payload: { stockIds: [f.stock.id] },
        },
      });
      const targets = await worker.withSystemJobContext(
        'allocation_relay',
        'outbox.read',
        (tx) =>
          tx.$queryRaw<
            { id: string; order_id: string }[]
          >`SELECT * FROM public.orca_allocation_events()`,
      );
      if (
        !targets.some((t) => t.id === event.id && t.order_id === waiting.id)
      ) {
        const evidence =
          await owner.$queryRaw`SELECT o.status AS order_status,e.status AS event_status,e.available_at<=now() AS ready,s.available_qty,e.payload->'stockIds' ? s.id::text AS matches,e.type FROM orders o JOIN outbox_events e ON e.tenant_id=o.tenant_id JOIN inventory_stocks s ON s.id=${f.stock.id}::uuid WHERE o.id=${waiting.id}::uuid AND e.id=${event.id}::uuid`;
        throw new Error(
          'Restock target missing: ' + JSON.stringify({ evidence, targets }),
        );
      }
      expect(
        targets.filter((t) => t.id === event.id).map((t) => t.order_id),
      ).toContain(waiting.id);
      expect(
        targets.filter((t) => t.id === event.id).map((t) => t.order_id),
      ).not.toContain(cancelled.id);
      await allocation.allocate(tenantId, waiting.id);
      await allocation.allocate(tenantId, cancelled.id);
      expect(
        (await owner.order.findUniqueOrThrow({ where: { id: waiting.id } }))
          .status,
      ).toBe('ALLOCATED');
      expect(
        await app.withOrcaContext(
          reminderContext,
          (tx) =>
            tx.$queryRaw`SELECT public.orca_order_backorder_reminder(${waiting.id}::uuid) AS reminder`,
        ),
      ).toEqual([{ reminder: false }]);
      expect(
        await owner.fulfillmentOrder.count({
          where: { parentOrderId: cancelled.id },
        }),
      ).toBe(0);
    });
    it('reserves only the named withdrawal lot with zero buyer COD', async () => {
      const f = await fixture(),
        order = await f.order(1);
      await owner.order.update({
        where: { id: order.id },
        data: {
          kind: 'WITHDRAWAL',
          requestedWarehouseId: f.warehouse.id,
          requestedLotId: f.lot.id,
          codAmount: 0,
          customerShippingFee: 0,
          shippingFeePayer: 'SENDER',
        },
      });
      await allocation.allocate(tenantId, order.id);
      const parcel = await owner.fulfillmentOrder.findFirstOrThrow({
        where: { parentOrderId: order.id },
      });
      expect(parcel.codAmount.toString()).toBe('0');
      const holds = await owner.inventoryReservation.findMany({
        where: { fulfillmentOrderId: parcel.id },
      });
      expect(holds).toHaveLength(1);
      expect(holds[0]?.stockId).toBe(f.stock.id);
    });
    it('allocates two required warehouses with exact COD and one parent billing allowance', async () => {
      const a = await fixture(),
        b = await fixture(),
        order = await a.order(2);
      await owner.warehouse.update({
        where: { id: b.warehouse.id },
        data: { provinceCode: '79', wardCode: '26734', region: 'SOUTH' },
      });
      await owner.orderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          orderId: order.id,
          productId: b.product.id,
          qty: 1,
          unitPrice: '150000',
        },
      });
      await owner.order.update({
        where: { id: order.id },
        data: { codAmount: 350000, totalAmount: 350000 },
      });
      await allocation.allocate(tenantId, order.id);
      const parcels = await owner.fulfillmentOrder.findMany({
        where: { parentOrderId: order.id },
        orderBy: { sequenceNo: 'asc' },
      });
      expect(parcels).toHaveLength(2);
      expect(parcels.map((p) => p.codAmount.toString()).sort()).toEqual([
        '150000',
        '230000',
      ]);
      for (const f of [a, b]) {
        const wave = await picking.createWave(
          {
            clientScanId: randomUUID(),
            assigneeId: staff,
            cutoffAt: (await databaseNow()).toISOString(),
          },
          f.context(manager, 'execution.create'),
        );
        if (
          !wave ||
          typeof wave !== 'object' ||
          Array.isArray(wave) ||
          typeof wave['waveId'] !== 'string'
        )
          throw new Error('No wave');
        const detail = await picking.lines(
          wave['waveId'],
          f.context(staff, 'execution.read'),
        );
        for (const line of detail.lines)
          await picking.confirm(
            line.id,
            {
              clientScanId: randomUUID(),
              expectedVersion: line.version,
              binScan: line.binCode,
              skuScan: line.sku,
              lotScan: line.lotCode,
              qty: line.remainingQty,
            },
            f.context(staff, 'inventory.update'),
          );
      }
      await worker.withSystemJobContext(
        'allocation_relay',
        'outbox.read',
        (tx) => tx.$executeRaw`SELECT public.orca_pick_billing_relay()`,
      );
      const source = await owner.outboxEvent.findFirstOrThrow({
        where: { aggregateId: order.id, type: 'billing.service_requested' },
      });
      const billing = new BillingFacade(worker),
        input = {
          tenantId,
          type: 'PICK_PACK_ORDER' as const,
          qty: '1',
          refType: 'ORDER',
          refId: order.id,
        };
      const before = await owner.serviceUsageMeter.findMany({
        where: { tenantId, feeType: 'PICK_PACK_ORDER' },
      });
      const usedBefore = before.reduce(
        (sum, row) => sum + Number(row.quantity),
        0,
      );
      await billing.record(input, { sourceEventId: source.id });
      await billing.record(input, { sourceEventId: source.id });
      expect(
        (
          await owner.serviceUsageMeter.findMany({
            where: { tenantId, feeType: 'PICK_PACK_ORDER' },
          })
        ).reduce((sum, row) => sum + Number(row.quantity), 0),
      ).toBe(usedBefore + 1);
    });
    it('allocates by proximity without carrier prices after TOTAL_COST retirement', async () => {
      const a = await fixture(),
        b = await fixture(),
        order = await a.order();
      await owner.warehouse.update({
        where: { id: b.warehouse.id },
        data: { provinceCode: '79', wardCode: '26734', region: 'SOUTH' },
      });
      await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId: b.warehouse.id,
          productId: a.product.id,
          lotId: a.lot.id,
          binId: b.bin.id,
          onHandQty: 4,
          stockState: 'SELLABLE',
          unitWeightG: 10,
          unitVolumeM3: '0.000001',
        },
      });
      const override = jest
        .spyOn(workerModule.get(AllocationPolicyPort), 'evaluate')
        .mockResolvedValue({
          strategy: 'NEAREST_WAREHOUSE',
          ruleId: null,
          ruleVersion: null,
        });
      try {
        await allocation.allocate(tenantId, order.id);
      } finally {
        override.mockRestore();
      }
      const parcel = await owner.fulfillmentOrder.findFirstOrThrow({
        where: { parentOrderId: order.id },
      });
      expect(parcel.warehouseId).toBe(a.warehouse.id);
      const decision = await owner.dispatchDecision.findFirstOrThrow({
        where: { fulfillmentOrderId: parcel.id, kind: 'ALLOCATION' },
      });
      expect(decision.decisionReason).toBe('NEAREST_WAREHOUSE');
      expect(decision.snapshot).toMatchObject({ version: 1, rank: 0 });
      expect(decision.snapshot).not.toHaveProperty('costSearch');
      const projection = (sellerUserId: string, seller = tenantId) =>
        app.withOrcaContext(
          {
            actorScope: 'TENANT',
            sellerUserId,
            tenantId: seller,
            action: 'orders.read',
          },
          (tx) =>
            tx.$queryRaw<
              {
                parcel_id: string;
                extra_shipping_fee_vnd: string;
                saved_goods_value_vnd: string;
              }[]
            >`SELECT * FROM public.orca_order_total_cost(${order.id}::uuid)`,
        );
      expect(await projection(sellerOwner)).toEqual([]);
      expect(await projection(sellerOwner, randomUUID())).toEqual([]);
      const sellerStaff = await owner.user.create({
        data: {
          id: randomUUID(),
          tenantId,
          email: `${randomUUID()}@example.test`,
          passwordHash: 'synthetic-only',
          fullName: 'Synthetic seller Staff',
        },
      });
      const sellerStaffRole = await owner.role.findUniqueOrThrow({
        where: { code: 'SELLER_STAFF' },
      });
      await owner.userRole.create({
        data: { userId: sellerStaff.id, tenantId, roleId: sellerStaffRole.id },
      });
      expect(await projection(sellerStaff.id)).toEqual([]);
      await allocation.allocate(tenantId, order.id);
      expect(
        await owner.dispatchDecision.count({
          where: { fulfillmentOrderId: parcel.id, kind: 'ALLOCATION' },
        }),
      ).toBe(1);
    });
    it('leaves durable operational evidence when allocation or wave retries are exhausted', async () => {
      const f = await fixture(),
        order = await f.order();
      await allocation.fail(tenantId, order.id);
      await allocation.fail(tenantId, order.id);
      expect(
        (await owner.order.findUniqueOrThrow({ where: { id: order.id } }))
          .status,
      ).toBe('MANUAL_REVIEW');
      expect(
        await owner.operationalException.count({
          where: { orderId: order.id, reasonCode: 'ALLOCATION_QUEUE_FAILED' },
        }),
      ).toBe(1);
      const request = await waveRequests.request(
        {
          clientScanId: randomUUID(),
          assigneeId: staff,
          cutoffAt: (await databaseNow()).toISOString(),
        },
        f.context(manager, 'execution.create'),
      );
      await workerWaves.fail(request.requestId);
      expect(
        await waveRequests.status(
          request.requestId,
          f.context(manager, 'execution.read'),
        ),
      ).toMatchObject({
        status: 'FAILED',
        errorCode: 'PICK.QUEUE_FAILED',
        waveId: null,
      });
    });
    it('rechecks operating debt without exposing balances to the allocator', async () => {
      const f = await fixture(),
        order = await f.order();
      await owner.sellerLedgerEntry.create({
        data: {
          id: randomUUID(),
          tenantId,
          accountKind: 'OPERATING',
          entryType: 'ADJUST',
          signedAmountVnd: '-2000000',
          sourceType: 'SYNTHETIC_TEST',
          sourceId: randomUUID(),
          componentKey: 'test-debt',
          effectiveAt: await databaseNow(),
          postedAt: new Date(),
          evidenceRef: 'synthetic-only',
        },
      });
      try {
        await allocation.allocate(tenantId, order.id);
        expect(
          await owner.fulfillmentOrder.count({
            where: { parentOrderId: order.id },
          }),
        ).toBe(0);
      } finally {
        await owner.sellerLedgerEntry.create({
          data: {
            id: randomUUID(),
            tenantId,
            accountKind: 'OPERATING',
            entryType: 'ADJUST',
            signedAmountVnd: '2000000',
            sourceType: 'SYNTHETIC_TEST',
            sourceId: randomUUID(),
            componentKey: 'test-cleared',
            effectiveAt: await databaseNow(),
            postedAt: new Date(),
            evidenceRef: 'synthetic-only',
          },
        });
      }
      await allocation.allocate(tenantId, order.id);
      expect(
        await owner.fulfillmentOrder.count({
          where: { parentOrderId: order.id },
        }),
      ).toBe(1);
    });
    it('does not expose another warehouse after assignment revoke', async () => {
      const f = await fixture();
      await owner.platformUserWarehouse.updateMany({
        where: { warehouseId: f.warehouse.id, platformUserId: staff },
        data: { revokedAt: new Date() },
      });
      await expect(
        picking.list(f.context(staff, 'execution.read')),
      ).rejects.toMatchObject({ code: 'PICK.FORBIDDEN' });
    });

    async function expire(orderId: string) {
      const holds = await owner.inventoryReservation.findMany({
        where: {
          fulfillmentOrder: { parentOrderId: orderId },
          status: 'ACTIVE',
        },
      });
      for (const hold of holds) {
        await owner.inventoryReservation.update({
          where: { id: hold.id },
          data: { expiresAt: new Date(Date.now() - 60000) },
        });
        await workerModule.get(InventoryFacade).release(
          {
            tenantId,
            warehouseId: hold.warehouseId,
            reservationId: hold.id,
            reason: 'EXPIRED',
            operationKey: `ttl:${hold.id}`,
          },
          {
            actorScope: 'SYSTEM',
            systemJob: 'reservation_sweep',
            jobId: hold.id,
            tenantId,
            action: 'inventory.update',
          },
        );
      }
      return holds;
    }
    it('renews TTL-released holds once through a durable scoped event and allows picking', async () => {
      const f = await fixture(),
        order = await f.order(1);
      await allocation.allocate(tenantId, order.id);
      const [expired] = await expire(order.id);
      if (!expired) throw new Error('Fixture hold missing');
      const events = await worker.withSystemJobContext(
        'allocation_relay',
        'outbox.read',
        (tx) =>
          tx.$queryRaw<
            { order_id: string }[]
          >`SELECT * FROM public.orca_allocation_events()`,
      );
      expect(events.some((e) => e.order_id === order.id)).toBe(true);
      await Promise.all([
        allocation.allocate(tenantId, order.id),
        allocation.allocate(tenantId, order.id),
      ]);
      const holds = await owner.inventoryReservation.findMany({
        where: {
          fulfillmentOrder: { parentOrderId: order.id },
          status: 'ACTIVE',
        },
      });
      expect(holds).toHaveLength(1);
      expect(holds[0]?.qty).toBe(1);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).reservedQty,
      ).toBe(1);
      expect(
        (
          await owner.inventoryReservation.findUniqueOrThrow({
            where: { id: expired.id },
          })
        ).status,
      ).toBe('EXPIRED');
      expect(
        await owner.fulfillmentOrder.count({
          where: { parentOrderId: order.id },
        }),
      ).toBe(1);
      const wave = await picking.createWave(
        {
          clientScanId: randomUUID(),
          assigneeId: staff,
          cutoffAt: (await databaseNow()).toISOString(),
        },
        f.context(manager, 'execution.create'),
      );
      if (
        !wave ||
        typeof wave !== 'object' ||
        Array.isArray(wave) ||
        typeof wave['waveId'] !== 'string'
      )
        throw new Error('Missing wave');
      const detail = await picking.lines(
        wave['waveId'],
        f.context(staff, 'execution.read'),
      );
      expect(detail.lines).toHaveLength(1);
      expect(detail.lines[0]?.remainingQty).toBe(1);
      const line = detail.lines[0];
      if (!line) throw new Error('Missing line');
      await picking.confirm(
        line.id,
        {
          clientScanId: randomUUID(),
          expectedVersion: line.version,
          binScan: line.binCode,
          skuScan: line.sku,
          lotScan: line.lotCode,
          qty: 1,
        },
        f.context(staff, 'inventory.update'),
      );
      expect(
        (
          await owner.fulfillmentOrder.findFirstOrThrow({
            where: { parentOrderId: order.id },
          })
        ).status,
      ).toBe('PICKED');
    });
    it('rolls renewal back and raises an explicit exception when another order takes the released stock', async () => {
      const f = await fixture(1),
        order = await f.order(1);
      await allocation.allocate(tenantId, order.id);
      await expire(order.id);
      const competing = await f.order(1);
      await allocation.allocate(tenantId, competing.id);
      await allocation.allocate(tenantId, order.id);
      expect(
        await owner.order.findUniqueOrThrow({ where: { id: order.id } }),
      ).toMatchObject({
        status: 'MANUAL_REVIEW',
        holdReason: 'RESERVATION_RENEWAL_REQUIRED',
      });
      expect(
        await owner.inventoryReservation.count({
          where: {
            fulfillmentOrder: { parentOrderId: order.id },
            status: 'ACTIVE',
          },
        }),
      ).toBe(0);
      expect(
        await owner.operationalException.count({
          where: {
            orderId: order.id,
            reasonCode: 'RESERVATION_RENEWAL_REQUIRED',
            status: 'OPEN',
          },
        }),
      ).toBe(1);
      await allocation.allocate(tenantId, order.id);
      expect(
        await owner.operationalException.count({
          where: {
            orderId: order.id,
            reasonCode: 'RESERVATION_RENEWAL_REQUIRED',
          },
        }),
      ).toBe(1);
    });
    it('does not renew cancelled orders or holds already assigned to a picker', async () => {
      const f = await fixture(),
        order = await f.order(1);
      await allocation.allocate(tenantId, order.id);
      await expire(order.id);
      await owner.order.update({
        where: { id: order.id },
        data: { status: 'CANCELLED' },
      });
      await allocation.allocate(tenantId, order.id);
      expect(
        await owner.inventoryReservation.count({
          where: {
            fulfillmentOrder: { parentOrderId: order.id },
            status: 'ACTIVE',
          },
        }),
      ).toBe(0);
      const assigned = await f.order(1);
      await allocation.allocate(tenantId, assigned.id);
      await picking.createWave(
        {
          clientScanId: randomUUID(),
          assigneeId: staff,
          cutoffAt: (await databaseNow()).toISOString(),
        },
        f.context(manager, 'execution.create'),
      );
      const before = await owner.inventoryReservation.findMany({
        where: { fulfillmentOrder: { parentOrderId: assigned.id } },
      });
      expect(before[0]?.status).toBe('PICK_ASSIGNED');
      await allocation.allocate(tenantId, assigned.id);
      expect(
        await owner.inventoryReservation.findMany({
          where: { fulfillmentOrder: { parentOrderId: assigned.id } },
        }),
      ).toEqual(before);
    });
    it('creates a wave from the 51st eligible parcel behind fifty expired ones', async () => {
      const f = await fixture(100);
      for (let n = 0; n < 51; n++) {
        const order = await f.order(1);
        await allocation.allocate(tenantId, order.id);
      }
      const children = await owner.fulfillmentOrder.findMany({
        where: { warehouseId: f.warehouse.id, status: 'STOCK_RESERVED' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      expect(children).toHaveLength(51);
      await owner.inventoryReservation.updateMany({
        where: {
          fulfillmentOrderId: { in: children.slice(0, 50).map((c) => c.id) },
        },
        data: { expiresAt: new Date(Date.now() - 60000) },
      });
      const last = children[50];
      if (!last) throw new Error('Missing 51st parcel');
      await picking.createWave(
        {
          clientScanId: randomUUID(),
          assigneeId: staff,
          cutoffAt: (await databaseNow()).toISOString(),
        },
        f.context(manager, 'execution.create'),
      );
      expect(
        (
          await owner.fulfillmentOrder.findUniqueOrThrow({
            where: { id: last.id },
          })
        ).status,
      ).toBe('PICK_ASSIGNED');
      expect(
        await owner.fulfillmentOrder.count({
          where: { warehouseId: f.warehouse.id, status: 'PICK_ASSIGNED' },
        }),
      ).toBe(1);
    }, 120000);
    it('allows a debt-free named-lot withdrawal while service is suspended but keeps sales BACKORDER blocked', async () => {
      const f = await fixture(),
        withdrawal = await f.order(1),
        sales = await f.order(1);
      await owner.order.update({
        where: { id: withdrawal.id },
        data: {
          kind: 'WITHDRAWAL',
          requestedWarehouseId: f.warehouse.id,
          requestedLotId: f.lot.id,
          codAmount: 0,
          customerShippingFee: 0,
          shippingFeePayer: 'SENDER',
        },
      });
      await owner.order.update({
        where: { id: sales.id },
        data: { status: 'BACKORDER', backorderSince: new Date() },
      });
      await owner.tenant.update({
        where: { id: tenantId },
        data: { serviceStatus: 'SUSPENDED' },
      });
      try {
        await allocation.allocate(tenantId, withdrawal.id);
        await allocation.allocate(tenantId, sales.id);
        const parcel = await owner.fulfillmentOrder.findFirstOrThrow({
          where: { parentOrderId: withdrawal.id },
        });
        expect(parcel.codAmount.toString()).toBe('0');
        expect(
          await owner.fulfillmentOrder.count({
            where: { parentOrderId: sales.id },
          }),
        ).toBe(0);
      } finally {
        await owner.tenant.update({
          where: { id: tenantId },
          data: { serviceStatus: 'ACTIVE' },
        });
      }
    });
    it('denies renewal from a human context even with a valid expired hold reference', async () => {
      const f = await fixture(),
        order = await f.order(1);
      await allocation.allocate(tenantId, order.id);
      const [hold] = await expire(order.id);
      if (!hold?.fulfillmentItemLotId) throw new Error('Missing hold');
      const lot = await owner.fulfillmentItemLot.findUniqueOrThrow({
        where: { id: hold.fulfillmentItemLotId },
      });
      await expect(
        appModule.get(InventoryFacade).reserveFefo(
          {
            tenantId,
            warehouseId: f.warehouse.id,
            fulfillmentOrderId: hold.fulfillmentOrderId,
            fulfillmentItemId: lot.fulfillmentItemId,
            productId: f.product.id,
            qty: hold.qty,
            expiredReservationId: hold.id,
            operationKey: `renew:${hold.id}`,
          },
          f.context(manager, 'inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      expect(
        await owner.inventoryReservation.count({
          where: {
            fulfillmentOrderId: hold.fulfillmentOrderId,
            status: 'ACTIVE',
          },
        }),
      ).toBe(0);
    });

    it('recovers TTL through real Redis relay/worker delivery and completes a durable pick-wave request', async () => {
      const redisUrl = process.env['ALLOCATION_TEST_REDIS_URL'];
      if (
        process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
        !redisUrl ||
        new URL(redisUrl).hostname !== '127.0.0.1'
      )
        throw new Error('Disposable loopback Redis is required');
      const connection = {
        host: '127.0.0.1',
        port: Number(new URL(redisUrl).port),
        maxRetriesPerRequest: null,
      };
      const name = `qa-allocation-${randomUUID()}`,
        waveName = `qa-wave-${randomUUID()}`;
      const queue = new Queue<{ tenantId: string; orderId: string }>(name, {
          connection,
        }),
        waves = new Queue<{ requestId: string }>(waveName, { connection });
      const events = new QueueEvents(name, { connection }),
        waveEvents = new QueueEvents(waveName, { connection });
      const processor = new AllocationProcessor(allocation),
        waveProcessor = new PickWaveProcessor(workerWaves);
      const consumer = new Worker(name, (job) => processor.process(job), {
          connection,
          concurrency: 1,
        }),
        waveConsumer = new Worker(
          waveName,
          (job) => waveProcessor.process(job),
          { connection, concurrency: 1 },
        );
      try {
        await Promise.all([
          events.waitUntilReady(),
          waveEvents.waitUntilReady(),
          consumer.waitUntilReady(),
          waveConsumer.waitUntilReady(),
        ]);
        const f = await fixture(),
          order = await f.order(1);
        await allocation.allocate(tenantId, order.id);
        await expire(order.id);
        const relay = new AllocationRelay(
          worker,
          queue,
          waves,
          workerWaves,
          new ConfigService(),
        );
        await relay.relay();
        const job = (
          await queue.getJobs(['waiting', 'active', 'completed'])
        ).find((j) => j.data.orderId === order.id);
        if (!job) throw new Error('Durable expiry event was not queued');
        await job.waitUntilFinished(events, 15000);
        expect(
          await owner.inventoryReservation.count({
            where: {
              fulfillmentOrder: { parentOrderId: order.id },
              status: 'ACTIVE',
            },
          }),
        ).toBe(1);
        const request = await waveRequests.request(
          {
            clientScanId: randomUUID(),
            assigneeId: staff,
            cutoffAt: (await databaseNow()).toISOString(),
          },
          f.context(manager, 'execution.create'),
        );
        await relay.relay();
        const waveJob = await waves.getJob(request.requestId);
        if (!waveJob) throw new Error('Wave request was not queued');
        await waveJob.waitUntilFinished(waveEvents, 15000);
        const status = await waveRequests.status(
          request.requestId,
          f.context(manager, 'execution.read'),
        );
        expect(status.status).toBe('COMPLETED');
        if (!status.waveId) throw new Error('Committed wave reference missing');
        expect(
          (
            await picking.lines(
              status.waveId,
              f.context(staff, 'execution.read'),
            )
          ).lines[0]?.remainingQty,
        ).toBe(1);
        await relay.relay();
        expect(
          await owner.inventoryReservation.count({
            where: {
              fulfillmentOrder: { parentOrderId: order.id },
              status: 'PICK_ASSIGNED',
            },
          }),
        ).toBe(1);
      } finally {
        await Promise.all([
          consumer.close(),
          waveConsumer.close(),
          events.close(),
          waveEvents.close(),
        ]);
        await Promise.all([
          queue.obliterate({ force: true }),
          waves.obliterate({ force: true }),
        ]);
        await Promise.all([queue.close(), waves.close()]);
      }
    }, 60000);

    it('keeps withdrawal blocked for inactive service or even small unpaid debt', async () => {
      const f = await fixture(),
        order = await f.order(1);
      await owner.order.update({
        where: { id: order.id },
        data: {
          kind: 'WITHDRAWAL',
          requestedWarehouseId: f.warehouse.id,
          requestedLotId: f.lot.id,
          codAmount: 0,
          customerShippingFee: 0,
          shippingFeePayer: 'SENDER',
        },
      });
      try {
        for (const serviceStatus of ['CLOSED', 'PENDING_ACTIVATION'] as const) {
          await owner.tenant.update({
            where: { id: tenantId },
            data: { serviceStatus },
          });
          await allocation.allocate(tenantId, order.id);
          expect(
            await owner.fulfillmentOrder.count({
              where: { parentOrderId: order.id },
            }),
          ).toBe(0);
        }
      } finally {
        await owner.tenant.update({
          where: { id: tenantId },
          data: { serviceStatus: 'ACTIVE' },
        });
      }
      const entry = {
        tenantId,
        accountKind: 'OPERATING' as const,
        entryType: 'ADJUST' as const,
        sourceType: 'SYNTHETIC_REVIEW',
        sourceId: randomUUID(),
        componentKey: randomUUID(),
        effectiveAt: await databaseNow(),
        postedAt: new Date(),
        evidenceRef: 'synthetic-only',
      };
      await owner.sellerLedgerEntry.create({
        data: { ...entry, id: randomUUID(), signedAmountVnd: '-1' },
      });
      try {
        await allocation.allocate(tenantId, order.id);
        expect(
          await owner.fulfillmentOrder.count({
            where: { parentOrderId: order.id },
          }),
        ).toBe(0);
      } finally {
        await owner.sellerLedgerEntry.create({
          data: {
            ...entry,
            id: randomUUID(),
            sourceId: randomUUID(),
            componentKey: randomUUID(),
            signedAmountVnd: '1',
            effectiveAt: await databaseNow(),
          },
        });
      }
      await allocation.allocate(tenantId, order.id);
      expect(
        await owner.fulfillmentOrder.count({
          where: { parentOrderId: order.id },
        }),
      ).toBe(1);
    });
    it('allows recorded contract closeout withdrawal but denies new sales and terminated contracts', async () => {
      const f = await fixture(),
        withdrawal = await f.order(1),
        sales = await f.order(1),
        afterTermination = await f.order(1);
      const seller = await owner.tenant.findUniqueOrThrow({
        where: { id: tenantId },
      });
      if (!seller.currentContractId) throw new Error('Missing contract');
      const original = await owner.sellerContract.findUniqueOrThrow({
        where: { id: seller.currentContractId },
      });
      const closeout = await owner.sellerContract.create({
        data: {
          ...original,
          id: randomUUID(),
          status: 'TERMINATING',
          closureRequestedAt: new Date(),
          asnWarehouseSelection: Prisma.DbNull,
        },
      });
      for (const id of [withdrawal.id, afterTermination.id])
        await owner.order.update({
          where: { id },
          data: {
            kind: 'WITHDRAWAL',
            requestedWarehouseId: f.warehouse.id,
            requestedLotId: f.lot.id,
            codAmount: 0,
            customerShippingFee: 0,
            shippingFeePayer: 'SENDER',
          },
        });
      try {
        await owner.tenant.update({
          where: { id: tenantId },
          data: { currentContractId: closeout.id, serviceStatus: 'SUSPENDED' },
        });
        await allocation.allocate(tenantId, withdrawal.id);
        await allocation.allocate(tenantId, sales.id);
        expect(
          await owner.fulfillmentOrder.count({
            where: { parentOrderId: withdrawal.id },
          }),
        ).toBe(1);
        expect(
          await owner.fulfillmentOrder.count({
            where: { parentOrderId: sales.id },
          }),
        ).toBe(0);
        await owner.sellerContract.update({
          where: { id: closeout.id },
          data: { status: 'TERMINATED' },
        });
        await allocation.allocate(tenantId, afterTermination.id);
        expect(
          await owner.fulfillmentOrder.count({
            where: { parentOrderId: afterTermination.id },
          }),
        ).toBe(0);
      } finally {
        await owner.tenant.update({
          where: { id: tenantId },
          data: { currentContractId: original.id, serviceStatus: 'ACTIVE' },
        });
      }
    });

    it('rolls every new hold back when renewal of the second split parcel fails', async () => {
      const a = await fixture(2),
        b = await fixture(2),
        order = await a.order(1);
      await owner.orderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          orderId: order.id,
          productId: b.product.id,
          qty: 1,
          unitPrice: '100000',
        },
      });
      await allocation.allocate(tenantId, order.id);
      const parcels = await owner.fulfillmentOrder.findMany({
        where: { parentOrderId: order.id },
        orderBy: { id: 'asc' },
      });
      expect(parcels).toHaveLength(2);
      const last = parcels[1];
      if (!last) throw new Error('Missing split parcel');
      const scarce = last.warehouseId === a.warehouse.id ? a : b;
      const holds = await expire(order.id);
      const competing = await scarce.order(2);
      await allocation.allocate(tenantId, competing.id);
      await allocation.allocate(tenantId, order.id);
      expect(
        (await owner.order.findUniqueOrThrow({ where: { id: order.id } }))
          .holdReason,
      ).toBe('RESERVATION_RENEWAL_REQUIRED');
      expect(
        await owner.inventoryReservation.count({
          where: {
            fulfillmentOrder: { parentOrderId: order.id },
            status: 'ACTIVE',
          },
        }),
      ).toBe(0);
      expect(
        await owner.inventoryOperationRecord.count({
          where: {
            tenantId,
            operationKey: { in: holds.map((h) => `renew:${h.id}`) },
          },
        }),
      ).toBe(0);
      const untouched = scarce === a ? b : a;
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: untouched.stock.id },
          })
        ).reservedQty,
      ).toBe(0);
      expect(
        await owner.fulfillmentOrder.findMany({
          where: { parentOrderId: order.id },
          orderBy: { id: 'asc' },
        }),
      ).toEqual(parcels);
    });
    it(
      'runs real HTTP intake, Redis normalization, allocation and physical pick without duplicate effects',
      async () => {
        const f = await fixture(4);
        const httpStaff = randomUUID();
        await owner.platformUser.create({
          data: {
            id: httpStaff,
            email: `${httpStaff}@example.test`,
            fullName: 'Synthetic HTTP staff',
            passwordHash: 'synthetic-only',
          },
        });
        const staffRole = await owner.role.findUniqueOrThrow({
          where: { code: 'WAREHOUSE_STAFF' },
        });
        await owner.platformUserRole.create({
          data: {
            id: randomUUID(),
            platformUserId: httpStaff,
            roleId: staffRole.id,
          },
        });
        await owner.platformUserWarehouse.create({
          data: {
            id: randomUUID(),
            platformUserId: httpStaff,
            warehouseId: f.warehouse.id,
          },
        });
        const redisUrl = process.env['ALLOCATION_TEST_REDIS_URL'];
        if (!redisUrl || new URL(redisUrl).hostname !== '127.0.0.1')
          throw new Error('Disposable Redis required');
        const connection = {
          host: '127.0.0.1',
          port: Number(new URL(redisUrl).port),
          maxRetriesPerRequest: null,
        };
        const directory = {
          get: async () => [
            {
              code: '01',
              name: 'Synthetic province',
              type: 'PROVINCE',
              parentCode: null,
            },
            {
              code: '00001',
              name: 'Synthetic ward',
              type: 'WARD',
              parentCode: '01',
            },
          ],
        };
        const principal = (token: string): AuthPrincipal => ({
          userId:
            token === 'seller'
              ? sellerOwner
              : token === 'manager'
                ? manager
                : httpStaff,
          tenantId: token === 'seller' ? tenantId : null,
          actorScope: token === 'seller' ? 'TENANT' : 'PLATFORM',
          sessionId: randomUUID(),
          email: 'qa@example.test',
          fullName: 'Synthetic QA',
          phone: null,
          avatarUrl: null,
          permissions: [],
          warehouseIds: [f.warehouse.id],
          roles: [
            token === 'seller'
              ? 'SELLER_OWNER'
              : token === 'manager'
                ? 'WAREHOUSE_MANAGER'
                : 'WAREHOUSE_STAFF',
          ],
        });
        const httpModule = await Test.createTestingModule({
          imports: [IntakeCatalogFixtureModule, OrdersModule, AllocationModule],
          controllers: [
            SellerOrdersController,
            PickingController,
            SellerWithdrawalController,
          ],
          providers: [
            {
              provide: IamService,
              useValue: {
                authenticate: async (token: string) => principal(token),
              },
            },
            { provide: ApiKeyManagementService, useValue: {} },
            I18nMessageService,
            { provide: APP_GUARD, useClass: AuthGuard },
            { provide: APP_GUARD, useClass: OrcaActionGuard },
            { provide: APP_FILTER, useClass: HttpExceptionFilter },
            { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
          ],
        })
          .overrideProvider(PrismaService)
          .useValue(app)
          .overrideProvider(OrderAddressDirectory)
          .useValue(directory)
          .compile();
        const normalizeModule = await Test.createTestingModule({
          imports: [
            IntakeCatalogFixtureModule,
            BullModule.forRoot({ connection }),
            OrdersWorkerModule,
          ],
        })
          .overrideProvider(PrismaService)
          .useValue(worker)
          .overrideProvider(OrderAddressDirectory)
          .useValue(directory)
          .compile();
        const http = httpModule.createNestApplication();
        http.useGlobalPipes(
          new ValidationPipe({
            transform: true,
            whitelist: true,
            forbidNonWhitelisted: true,
          }),
        );
        const events = new QueueEvents(ORDER_NORMALIZE_QUEUE, { connection });
        try {
          await normalizeModule.init();
          await events.waitUntilReady();
          await http.listen(0, '127.0.0.1');
          const base = `http://127.0.0.1:${(http.getHttpServer().address() as AddressInfo).port}/v1`;
          const send = async (
            path: string,
            token: string,
            body?: unknown,
            key?: string,
          ) => {
            const response = await fetch(`${base}/${path}`, {
              method: body === undefined ? 'GET' : 'POST',
              headers: {
                authorization: `Bearer ${token}`,
                'content-type': 'application/json',
                ...(key ? { 'x-idempotency-key': key } : {}),
              },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            const envelope = (await response.json()) as {
              success: boolean;
              data: {
                orderId: string;
                requestId: string;
                waveId: string;
                status: string;
                lines: {
                  id: string;
                  version: number;
                  binCode: string;
                  sku: string;
                  lotCode: string;
                }[];
              };
            };
            return { status: response.status, body: envelope };
          };
          const key = randomUUID(),
            input = {
              externalOrderCode: randomUUID(),
              sourceChannel: 'synthetic-http',
              recipientName: 'Synthetic recipient',
              recipientPhone: '0900000000',
              recipientAddress: 'Synthetic address',
              toProvinceCode: '01',
              toWardCode: '00001',
              codAmount: '200000',
              declaredValue: '200000',
              customerShippingFee: '30000',
              shippingFeePayer: 'RECIPIENT',
              items: [{ productId: f.product.id, qty: 2, unitPrice: '100000' }],
            };
          expect(
            (
              await send(
                'orders',
                'seller',
                { ...input, items: [{ ...input.items[0], qty: 0 }] },
                randomUUID(),
              )
            ).status,
          ).toBe(400);
          expect((await send('orders', 'seller', input)).status).toBe(400);
          const accepted = await send('orders', 'seller', input, key);
          expect(accepted).toMatchObject({
            status: 202,
            body: { success: true, data: { status: 'RECEIVED' } },
          });
          const orderId: string = accepted.body.data.orderId;
          expect(
            (await send('orders', 'seller', input, key)).body.data.orderId,
          ).toBe(orderId);
          expect(
            (
              await send(
                'orders',
                'seller',
                { ...input, recipientName: 'Changed' },
                key,
              )
            ).status,
          ).toBe(409);
          expect(
            await owner.order.count({
              where: { externalOrderCode: input.externalOrderCode, tenantId },
            }),
          ).toBe(1);
          const event = await owner.outboxEvent.findFirstOrThrow({
            where: { aggregateId: orderId, type: 'order.received' },
          });
          const queue = normalizeModule.get<Queue>(
            getQueueToken(ORDER_NORMALIZE_QUEUE),
          );
          // The committed outbox payload is delivered explicitly; the intake relay timer is disabled in Jest.
          const job = await queue.add(
            'normalize',
            { tenantId, orderId, eventId: event.id },
            { jobId: event.id },
          );
          await job.waitUntilFinished(events, 15000);
          expect(
            (await owner.order.findUniqueOrThrow({ where: { id: orderId } }))
              .status,
          ).toBe('VALIDATED');
          await allocation.allocate(tenantId, orderId);
          expect(
            (await owner.order.findUniqueOrThrow({ where: { id: orderId } }))
              .status,
          ).toBe('ALLOCATED');
          const scope = `warehouseId=${f.warehouse.id}`;
          expect(
            (
              await send(`warehouse-ops/waves?${scope}`, 'staff', {
                clientScanId: randomUUID(),
                assigneeId: httpStaff,
                cutoffAt: (await databaseNow()).toISOString(),
              })
            ).status,
          ).toBe(403);
          const request = await send(
            `warehouse-ops/waves?${scope}`,
            'manager',
            {
              clientScanId: randomUUID(),
              assigneeId: httpStaff,
              cutoffAt: (await databaseNow()).toISOString(),
            },
          );
          expect(request.status).toBe(202);
          await workerWaves.process(request.body.data.requestId);
          const completed = await send(
            `warehouse-ops/wave-requests/${request.body.data.requestId}?${scope}`,
            'manager',
          );
          expect(completed.body.data.status).toBe('COMPLETED');
          const waveId: string = completed.body.data.waveId;
          const detail = await send(
            `warehouse-ops/waves/${waveId}?${scope}`,
            'staff',
          );
          expect(detail.status).toBe(200);
          expect(JSON.stringify(detail.body)).not.toMatch(
            /codAmount|recipientPhone|unitPrice|signedAmount/,
          );
          const line = detail.body.data.lines[0];
          if (!line) throw new Error('HTTP wave has no pick line');
          const scan = {
            clientScanId: randomUUID(),
            expectedVersion: line.version,
            binScan: line.binCode,
            skuScan: line.sku,
            lotScan: line.lotCode,
            qty: 2,
          };
          for (const invalid of [
            { binScan: 'WRONG' },
            { skuScan: 'WRONG' },
            { lotScan: 'WRONG' },
            { qty: 3 },
          ]) {
            expect(
              (
                await send(
                  `warehouse-ops/pick-lines/${line.id}/confirm?${scope}`,
                  'staff',
                  { ...scan, ...invalid },
                )
              ).status,
            ).toBe(422);
          }
          expect(
            (
              await owner.inventoryStock.findUniqueOrThrow({
                where: { id: f.stock.id },
              })
            ).onHandQty,
          ).toBe(4);
          const picked = await send(
            `warehouse-ops/pick-lines/${line.id}/confirm?${scope}`,
            'staff',
            scan,
          );
          expect(picked.status).toBe(200);
          const replay = await send(
            `warehouse-ops/pick-lines/${line.id}/confirm?${scope}`,
            'staff',
            scan,
          );
          expect(replay.status).toBe(200);
          expect(replay.body.data).toEqual(picked.body.data);
          expect(
            (
              await owner.inventoryStock.findUniqueOrThrow({
                where: { id: f.stock.id },
              })
            ).onHandQty,
          ).toBe(2);
          expect(
            (await owner.pickWave.findUniqueOrThrow({ where: { id: waveId } }))
              .status,
          ).toBe('COMPLETED');
          expect((await send(`orders/${orderId}`, 'seller')).status).toBe(200);
          if (process.env['ALLOCATION_TEST_UI'] === '1') {
            const withdrawalsBefore = await owner.order.count({
              where: { tenantId, kind: 'WITHDRAWAL' },
            });
            const uiOrder = await f.order(1);
            await owner.order.update({
              where: { id: uiOrder.id },
              data: { createdAt: new Date(Date.now() - 120000) },
            });
            await allocation.allocate(tenantId, uiOrder.id);
            const name = `qa-ui-wave-${randomUUID()}`;
            const uiQueue = new Queue<{ requestId: string }>(name, {
              connection,
            });
            const allocateQueue = new Queue<{
              tenantId: string;
              orderId: string;
            }>(`qa-ui-allocate-${randomUUID()}`, { connection });
            const processor = new PickWaveProcessor(workerWaves);
            const consumer = new Worker(name, (job) => processor.process(job), {
              connection,
              concurrency: 1,
            });
            const allocateProcessor = new AllocationProcessor(allocation);
            const allocateConsumer = new Worker(
              allocateQueue.name,
              (job) => allocateProcessor.process(job),
              { connection, concurrency: 1 },
            );
            const relay = new AllocationRelay(
              worker,
              allocateQueue,
              uiQueue,
              workerWaves,
              new ConfigService(),
            );
            const dir = resolve(
              __dirname,
              '../../../../../../outputs/sprint5-review',
            );
            const done = resolve(dir, 'flow-ui.done');
            await writeFile(
              resolve(dir, 'flow-ui-context.json'),
              JSON.stringify({
                base,
                warehouse: {
                  id: f.warehouse.id,
                  name: f.warehouse.name,
                  code: f.warehouse.code,
                },
                staff: { id: httpStaff, fullName: 'Synthetic HTTP staff' },
                manager: principal('manager'),
                picker: principal('staff'),
                seller: { ...principal('seller'), serviceStatus: 'ACTIVE' },
                orderId: uiOrder.id,
                bin: f.bin.code,
                sku: f.product.sku,
                lot: f.lot.lotCode,
              }),
            );
            let running = false;
            const timer = setInterval(() => {
              if (running) return;
              running = true;
              void relay
                .relay()
                .catch(() => undefined)
                .finally(() => {
                  running = false;
                });
            }, 500);
            try {
              const deadline = Date.now() + 12 * 60000;
              let finished = false;
              while (Date.now() < deadline) {
                try {
                  await access(done);
                  finished = true;
                  break;
                } catch {
                  await delay(500);
                }
              }
              expect(finished).toBe(true);
              const withdrawals = await owner.order.findMany({
                where: { tenantId, kind: 'WITHDRAWAL' },
              });
              expect(withdrawals).toHaveLength(withdrawalsBefore + 1);
              const withdrawal = withdrawals.find(
                (row) => row.requestedLotId === f.lot.id,
              );
              if (!withdrawal) throw new Error('UI withdrawal was not created');
              expect(withdrawal.codAmount.toString()).toBe('0');
              expect(
                (
                  await owner.fulfillmentOrder.findFirstOrThrow({
                    where: { parentOrderId: withdrawal.id },
                  })
                ).status,
              ).toBe('PICKED');
              expect(
                (
                  await owner.inventoryStock.findUniqueOrThrow({
                    where: { id: f.stock.id },
                  })
                ).onHandQty,
              ).toBe(0);
              expect(
                (
                  await owner.fulfillmentOrder.findFirstOrThrow({
                    where: { parentOrderId: uiOrder.id },
                  })
                ).status,
              ).toBe('PICKED');
            } finally {
              clearInterval(timer);
              while (running) await delay(50);
              await consumer.close();
              await allocateConsumer.close();
              await uiQueue.obliterate({ force: true });
              await allocateQueue.obliterate({ force: true });
              await uiQueue.close();
              await allocateQueue.close();
            }
          }
        } finally {
          await http.close();
          await events.close();
          await normalizeModule.close();
        }
      },
      process.env['ALLOCATION_TEST_UI'] === '1' ? 900000 : 60000,
    );

    it.each([3, 4])(
      'handles demand requiring %i warehouses atomically with exact tiny COD',
      async (count) => {
        const fixtures = [];
        for (let i = 0; i < count; i++) fixtures.push(await fixture(1));
        const first = fixtures[0];
        if (!first) throw new Error('Missing fixture');
        const order = await first.order(1);
        for (const f of fixtures.slice(1))
          await owner.orderItem.create({
            data: {
              id: randomUUID(),
              tenantId,
              orderId: order.id,
              productId: f.product.id,
              qty: 1,
              unitPrice: '100000',
            },
          });
        await owner.order.update({
          where: { id: order.id },
          data: {
            codAmount: '1001',
            customerShippingFee: '0',
            totalAmount: String(count * 100000),
          },
        });
        await allocation.allocate(tenantId, order.id);
        const saved = await owner.order.findUniqueOrThrow({
          where: { id: order.id },
        });
        const parcels = await owner.fulfillmentOrder.findMany({
          where: { parentOrderId: order.id },
          orderBy: { sequenceNo: 'asc' },
        });
        expect(saved.status).toBe(count === 3 ? 'ALLOCATED' : 'MANUAL_REVIEW');
        expect(parcels).toHaveLength(count === 3 ? 3 : 0);
        expect(
          await owner.inventoryReservation.count({
            where: {
              fulfillmentOrder: { parentOrderId: order.id },
              status: 'ACTIVE',
            },
          }),
        ).toBe(count === 3 ? 3 : 0);
        if (count === 3) {
          expect(
            parcels.reduce(
              (sum, p) => sum + BigInt(p.codAmount.toFixed(0)),
              0n,
            ),
          ).toBe(1001n);
          expect(parcels.every((p) => p.codAmount.gte(0))).toBe(true);
          expect(
            parcels
              .slice(1)
              .every((p) => BigInt(p.codAmount.toFixed(0)) % 1000n === 0n),
          ).toBe(true);
        }
      },
    );

    it('selects earliest eligible expiry and excludes expired, too-short and recalled lots', async () => {
      const f = await fixture(0);
      await owner.product.update({
        where: { id: f.product.id },
        data: { trackExpiry: true, shelfLifeDays: 365, minOutboundDays: 7 },
      });
      const lots = [];
      for (const [days, status] of [
        [-1, 'SELLABLE'],
        [3, 'SELLABLE'],
        [10, 'SELLABLE'],
        [15, 'SELLABLE'],
        [9, 'RECALLED'],
      ] as const) {
        const lot = await owner.productLot.create({
          data: {
            id: randomUUID(),
            tenantId,
            productId: f.product.id,
            lotCode: randomUUID(),
            firstReceivedAt: new Date('2026-01-01'),
            manufacturedOn: new Date('2026-01-01'),
            expiresOn: new Date(Date.now() + days * 86400000),
            status,
          },
        });
        lots.push(lot);
        await owner.inventoryStock.create({
          data: {
            id: randomUUID(),
            tenantId,
            warehouseId: f.warehouse.id,
            productId: f.product.id,
            lotId: lot.id,
            binId: f.bin.id,
            onHandQty: 1,
            stockState: 'SELLABLE',
            unitWeightG: 10,
            unitVolumeM3: '0.000001',
          },
        });
      }
      const order = await f.order(1);
      await allocation.allocate(tenantId, order.id);
      const holds = await owner.inventoryReservation.findMany({
        where: { fulfillmentOrder: { parentOrderId: order.id } },
      });
      expect(holds).toHaveLength(1);
      const hold = holds[0];
      if (!hold?.stockId) throw new Error('Eligible expiry hold missing');
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: hold.stockId },
          })
        ).lotId,
      ).toBe(lots[2]?.id);
    });

    it('recovers a wave request after the final job and its failure persistence both encounter an outage', async () => {
      const redisUrl = process.env['ALLOCATION_TEST_REDIS_URL'];
      if (!redisUrl || new URL(redisUrl).hostname !== '127.0.0.1')
        throw new Error('Disposable Redis required');
      const connection = {
        host: '127.0.0.1',
        port: Number(new URL(redisUrl).port),
        maxRetriesPerRequest: null,
      };
      const f = await fixture(),
        order = await f.order(1);
      await allocation.allocate(tenantId, order.id);
      const request = await waveRequests.request(
        {
          clientScanId: randomUUID(),
          assigneeId: staff,
          cutoffAt: (await databaseNow()).toISOString(),
        },
        f.context(manager, 'execution.create'),
      );
      const name = `qa-outage-${randomUUID()}`;
      const queue = new Queue<{ requestId: string }>(name, { connection });
      const allocations = new Queue<{ tenantId: string; orderId: string }>(
        `qa-outage-allocate-${randomUUID()}`,
        { connection },
      );
      const events = new QueueEvents(name, { connection });
      // Fault injection is limited to the persistence-facing request methods; Redis remains real.
      const processFailure = jest
        .spyOn(workerWaves, 'process')
        .mockRejectedValue(new Error('Synthetic database unavailable'));
      const persistFailure = jest
        .spyOn(workerWaves, 'fail')
        .mockRejectedValue(new Error('Synthetic database unavailable'));
      const processor = new PickWaveProcessor(workerWaves);
      let notifyFailure: (() => void) | undefined;
      const terminalFailure = new Promise<void>((resolve) => {
        notifyFailure = resolve;
      });
      const consumer = new Worker(name, (job) => processor.process(job), {
        connection,
        concurrency: 1,
      });
      consumer.on('failed', (job, error) => {
        void processor
          .failed(job, error)
          .catch(() => undefined)
          .finally(() => notifyFailure?.());
      });
      try {
        await Promise.all([events.waitUntilReady(), consumer.waitUntilReady()]);
        const job = await queue.add(
          'create-wave',
          { requestId: request.requestId },
          { jobId: request.requestId, attempts: 1, removeOnFail: false },
        );
        await expect(job.waitUntilFinished(events, 15000)).rejects.toThrow(
          'Synthetic database unavailable',
        );
        await terminalFailure;
        processFailure.mockRestore();
        persistFailure.mockRestore();
        const relay = new AllocationRelay(
          worker,
          allocations,
          queue,
          workerWaves,
          new ConfigService(),
        );
        for (let attempt = 0; attempt < 3; attempt++) await relay.relay();
        const state = await queue.getJob(request.requestId);
        if (!state) throw new Error('Durable wave job disappeared');
        const status = await waveRequests.status(
          request.requestId,
          f.context(manager, 'execution.read'),
        );
        // A recovered system must retry or surface a terminal failure, rather than poll forever.
        expect({
          requestStatus: status.status,
          jobStatus: await state.getState(),
        }).not.toEqual({ requestStatus: 'PROCESSING', jobStatus: 'failed' });
      } finally {
        processFailure.mockRestore();
        persistFailure.mockRestore();
        await consumer.close();
        await events.close();
        await queue.obliterate({ force: true });
        await allocations.obliterate({ force: true });
        await queue.close();
        await allocations.close();
      }
    }, 60000);

    it('rejects HTTP withdrawal of 99 against 98 available with no persisted side effects, including retries', async () => {
      const f = await fixture(98);
      const principal: AuthPrincipal = {
        userId: sellerOwner,
        tenantId,
        actorScope: 'TENANT',
        sessionId: randomUUID(),
        email: 'synthetic@example.test',
        fullName: 'Synthetic Owner',
        phone: null,
        avatarUrl: null,
        roles: ['SELLER_OWNER'],
        permissions: [],
        warehouseIds: [],
      };
      const module = await Test.createTestingModule({
        imports: [IntakeCatalogFixtureModule, OrdersModule],
        controllers: [SellerWithdrawalController],
        providers: [
          {
            provide: IamService,
            useValue: { authenticate: async () => principal },
          },
          I18nMessageService,
          { provide: APP_GUARD, useClass: AuthGuard },
          { provide: APP_GUARD, useClass: OrcaActionGuard },
          { provide: APP_FILTER, useClass: HttpExceptionFilter },
          { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
        ],
      })
        .overrideProvider(PrismaService)
        .useValue(app)
        .overrideProvider(OrderAddressDirectory)
        .useValue({
          get: async () => [
            {
              code: '01',
              name: 'Synthetic province',
              type: 'PROVINCE',
              parentCode: null,
            },
            {
              code: '00001',
              name: 'Synthetic ward',
              type: 'WARD',
              parentCode: '01',
            },
          ],
        })
        .compile();
      const http = module.createNestApplication();
      http.useGlobalPipes(
        new ValidationPipe({
          transform: true,
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      );
      try {
        const service = module.get(SellerWithdrawalService);
        const scope = {
          actorScope: 'TENANT' as const,
          sellerUserId: sellerOwner,
          tenantId,
          action: 'withdrawal.create' as const,
        };
        const previous = (await service.options(scope)).address;
        const address = await service.registerAddress(
          { ...scope, action: 'withdrawal.update' },
          {
            recipientName: 'Synthetic QA',
            recipientPhone: '0900000000',
            address: 'Synthetic QA registered address',
            provinceCode: '01',
            wardCode: '00001',
            expectedVersion: previous?.version ?? 0,
          },
        );
        const snapshot = async () => ({
          orders: await owner.order.count({ where: { tenantId } }),
          items: await owner.orderItem.count({ where: { tenantId } }),
          fulfillments: await owner.fulfillmentOrder.count({
            where: { tenantId },
          }),
          reservations: await owner.inventoryReservation.count({
            where: { tenantId },
          }),
          idempotencyKeys: await owner.idempotencyKey.count({
            where: { tenantId },
          }),
          outbox: await owner.outboxEvent.count({ where: { tenantId } }),
          stock: await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
            select: {
              onHandQty: true,
              reservedQty: true,
              availableQty: true,
              version: true,
            },
          }),
        });
        const before = await snapshot();
        expect(before.stock).toMatchObject({
          onHandQty: 98,
          reservedQty: 0,
          availableQty: 98,
        });
        await http.listen(0, '127.0.0.1');
        const endpoint = `http://127.0.0.1:${(http.getHttpServer().address() as AddressInfo).port}/v1/orders/withdrawals`;
        const key = randomUUID();
        for (const clientRequestId of [key, key, randomUUID()]) {
          const response = await fetch(endpoint, {
            method: 'POST',
            headers: {
              authorization: 'Bearer synthetic-owner',
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              clientRequestId,
              warehouseId: f.warehouse.id,
              productId: f.product.id,
              lotId: f.lot.id,
              qty: 99,
              addressVersion: address.version,
            }),
          });
          expect(response.status).toBe(422);
          expect(await response.json()).toMatchObject({
            success: false,
            error: {
              code: 'ORDERS.WITHDRAWAL_STOCK_UNAVAILABLE',
              statusCode: 422,
            },
          });
          expect(await snapshot()).toEqual(before);
        }
      } finally {
        await http.close();
      }
    });

    it('accepts Owner withdrawal only to its registered address, allocates the named lot and preserves replay across suspension', async () => {
      const f = await fixture(4);
      const directory = {
        get: async () => [
          {
            code: '01',
            name: 'Synthetic province',
            type: 'PROVINCE',
            parentCode: null,
          },
          {
            code: '00001',
            name: 'Synthetic ward',
            type: 'WARD',
            parentCode: '01',
          },
        ],
      };
      const module = await Test.createTestingModule({
        imports: [IntakeCatalogFixtureModule, OrdersModule],
      })
        .overrideProvider(PrismaService)
        .useValue(app)
        .overrideProvider(OrderAddressDirectory)
        .useValue(directory)
        .compile();
      const service = module.get(SellerWithdrawalService);
      const context = {
        actorScope: 'TENANT' as const,
        sellerUserId: sellerOwner,
        tenantId,
        action: 'withdrawal.create' as const,
      };
      const addressContext = {
        ...context,
        action: 'withdrawal.update' as const,
      };
      const addressVersion =
        ((await service.options(context)).address?.version ?? 0) + 1;
      const auditBefore = await owner.outboxEvent.count({
        where: { tenantId, type: 'seller.withdrawal_address_registered' },
      });
      const input = {
        clientRequestId: randomUUID(),
        warehouseId: f.warehouse.id,
        productId: f.product.id,
        lotId: f.lot.id,
        qty: 2,
        addressVersion,
      };
      try {
        await expect(service.create(context, input)).rejects.toMatchObject({
          code: 'ORDERS.STALE_VERSION',
        });
        await expect(
          service.registerAddress(addressContext, {
            recipientName: 'Synthetic seller',
            recipientPhone: '0900000000',
            address: 'Synthetic registered address',
            provinceCode: '01',
            wardCode: '99999',
            expectedVersion: addressVersion - 1,
          }),
        ).rejects.toMatchObject({ code: 'ORDERS.INVALID_ADDRESS' });
        const addressInput = {
          recipientName: 'Synthetic seller',
          recipientPhone: '0900000000',
          address: `Synthetic registered address ${randomUUID()}`,
          provinceCode: '01',
          wardCode: '00001',
          expectedVersion: addressVersion - 1,
        };
        const address = await service.registerAddress(
          addressContext,
          addressInput,
        );
        expect(
          await service.registerAddress(addressContext, addressInput),
        ).toEqual(address);
        expect(
          await owner.outboxEvent.count({
            where: { tenantId, type: 'seller.withdrawal_address_registered' },
          }),
        ).toBe(auditBefore + 1);
        await expect(
          service.registerAddress(addressContext, {
            ...addressInput,
            address: 'Different address',
          }),
        ).rejects.toMatchObject({ code: 'ORDERS.STALE_VERSION' });
        const options = await service.options(context);
        expect(options.address).toEqual(address);
        const optionItems = [...options.items];
        let optionCursor = options.nextCursor;
        for (let page = 0; optionCursor && page < 10; page++) {
          const next = await service.options(context, optionCursor);
          optionItems.push(...next.items);
          optionCursor = next.nextCursor;
        }
        expect(optionCursor).toBeNull();
        expect(optionItems).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              warehouseId: f.warehouse.id,
              productId: f.product.id,
              lotId: f.lot.id,
              availableQty: 4,
            }),
          ]),
        );
        await expect(
          service.create(
            { ...context, tenantId: '00000100-0000-0000-0000-000000000002' },
            input,
          ),
        ).rejects.toMatchObject({ code: 'ORDERS.WITHDRAWAL_FORBIDDEN' });
        await expect(
          service.create(context, {
            ...input,
            clientRequestId: randomUUID(),
            qty: 5,
          }),
        ).rejects.toMatchObject({
          code: 'ORDERS.WITHDRAWAL_STOCK_UNAVAILABLE',
        });
        await expect(
          service.create(context, {
            ...input,
            clientRequestId: randomUUID(),
            lotId: randomUUID(),
          }),
        ).rejects.toMatchObject({
          code: 'ORDERS.WITHDRAWAL_STOCK_UNAVAILABLE',
        });
        const [first, second] = await Promise.all([
          service.create(context, input),
          service.create(context, input),
        ]);
        expect(first.orderId).toBe(second.orderId);
        expect(
          await owner.order.count({
            where: {
              tenantId,
              externalOrderCode: `WD-${input.clientRequestId}`,
            },
          }),
        ).toBe(1);
        const saved = await owner.order.findUniqueOrThrow({
          where: { id: first.orderId },
        });
        expect(saved).toMatchObject({
          kind: 'WITHDRAWAL',
          status: 'VALIDATED',
          requestedWarehouseId: f.warehouse.id,
          requestedLotId: f.lot.id,
          recipientAddress: address.address,
          withdrawalAddressVersion: addressVersion,
        });
        expect(saved.codAmount.toString()).toBe('0');
        expect(saved.customerShippingFee.toString()).toBe('0');
        expect(
          await owner.outboxEvent.count({
            where: { aggregateId: saved.id, type: 'order.validated' },
          }),
        ).toBe(1);
        await expect(
          service.create(context, { ...input, qty: 1 }),
        ).rejects.toMatchObject({ code: 'ORDERS.IDEMPOTENCY_CONFLICT' });
        await owner.tenant.update({
          where: { id: tenantId },
          data: { serviceStatus: 'SUSPENDED' },
        });
        try {
          expect((await service.create(context, input)).orderId).toBe(saved.id);
          const closeout = await service.create(context, {
            ...input,
            clientRequestId: randomUUID(),
            qty: 1,
          });
          await allocation.allocate(tenantId, closeout.orderId);
          expect(
            await owner.fulfillmentOrder.count({
              where: { parentOrderId: closeout.orderId },
            }),
          ).toBe(1);
        } finally {
          await owner.tenant.update({
            where: { id: tenantId },
            data: { serviceStatus: 'ACTIVE' },
          });
        }
        await allocation.allocate(tenantId, saved.id);
        const holds = await owner.inventoryReservation.findMany({
          where: { fulfillmentOrder: { parentOrderId: saved.id } },
          include: { orcaStock: true },
        });
        expect(holds).toHaveLength(1);
        expect(holds[0]?.orcaStock?.lotId).toBe(f.lot.id);
        expect(holds[0]?.qty).toBe(2);
        await owner.sellerLedgerEntry.create({
          data: {
            id: randomUUID(),
            tenantId,
            accountKind: 'OPERATING',
            entryType: 'ADJUST',
            signedAmountVnd: '-1',
            sourceType: 'SYNTHETIC_TEST',
            sourceId: randomUUID(),
            componentKey: 'withdrawal-debt',
            effectiveAt: await databaseNow(),
            postedAt: await databaseNow(),
            evidenceRef: 'synthetic-only',
          },
        });
        const withdrawalAfterPayment = {
          ...input,
          clientRequestId: randomUUID(),
          qty: 1,
        };
        await expect(
          service.create(context, withdrawalAfterPayment),
        ).rejects.toMatchObject({ code: 'ORDERS.WITHDRAWAL_BLOCKED' });
        const principal: AuthPrincipal = {
          actorScope: 'TENANT',
          tenantId,
          userId: sellerOwner,
          sessionId: randomUUID(),
          email: 'synthetic@example.test',
          fullName: 'Synthetic Owner',
          phone: null,
          avatarUrl: null,
          roles: ['SELLER_OWNER'],
          permissions: [],
        };
        const secret = 'synthetic-debt-payment-webhook';
        const accountNumber = '123456789';
        const config = new ConfigService({
          NODE_ENV: 'test',
          SEPAY_WEBHOOK_SECRET: secret,
          SEPAY_BANK_CODE: 'TEST',
          SEPAY_BANK_BIN: '970001',
          SEPAY_ACCOUNT_NUMBER: accountNumber,
        });
        const payments = new DebtPaymentService(app, config);
        const bill = await payments.create(principal, randomUUID());
        expect(bill).toMatchObject({ status: 'PENDING', amountVnd: '1' });
        if (!bill.id || !bill.bankTransfer)
          throw new Error('Expected payment instructions');
        await expect(
          service.create(context, withdrawalAfterPayment),
        ).rejects.toMatchObject({ code: 'ORDERS.WITHDRAWAL_BLOCKED' });
        const rawBody = Buffer.from(
          JSON.stringify({
            id: randomBytes(6).readUIntBE(0, 6).toString(),
            transferType: 'in',
            transferAmount: 1,
            accountNumber,
            transactionDate: (await databaseNow()).toISOString(),
            content: bill.bankTransfer.content,
          }),
        );
        const timestamp = Math.floor(Date.now() / 1000).toString();
        const signature = createHmac('sha256', secret)
          .update(`${timestamp}.`)
          .update(rawBody)
          .digest('hex');
        const webhook = new SepayWebhookService(app, config);
        const notice = { rawBody, timestamp, signature: `sha256=${signature}` };
        await expect(webhook.receive(notice)).resolves.toMatchObject({
          match: 'POSTED',
        });
        await expect(webhook.receive(notice)).resolves.toMatchObject({
          match: 'POSTED',
        });
        await expect(payments.get(principal, bill.id)).resolves.toMatchObject({
          status: 'POSTED',
          amountVnd: '1',
          currentDebtVnd: '0',
        });
        await expect(
          service.create(context, withdrawalAfterPayment),
        ).resolves.toMatchObject({
          status: 'VALIDATED',
          replayed: false,
        });
        await owner.user.update({
          where: { id: sellerOwner },
          data: { status: 'LOCKED' },
        });
        try {
          await expect(service.create(context, input)).rejects.toMatchObject({
            code: 'ORDERS.WITHDRAWAL_FORBIDDEN',
          });
        } finally {
          await owner.user.update({
            where: { id: sellerOwner },
            data: { status: 'ACTIVE' },
          });
        }
        const usageBefore = await owner.serviceUsageMeter.findMany({
          where: { tenantId, feeType: 'PICK_PACK_ORDER' },
        });
        const wave = await picking.createWave(
          {
            clientScanId: randomUUID(),
            assigneeId: staff,
            cutoffAt: (await databaseNow()).toISOString(),
          },
          f.context(manager, 'execution.create'),
        );
        if (
          !wave ||
          typeof wave !== 'object' ||
          Array.isArray(wave) ||
          typeof wave['waveId'] !== 'string'
        )
          throw new Error('Missing withdrawal wave');
        const lines = await picking.lines(
          wave['waveId'],
          f.context(staff, 'execution.read'),
        );
        for (const line of lines.lines)
          await picking.confirm(
            line.id,
            {
              clientScanId: randomUUID(),
              expectedVersion: line.version,
              binScan: line.binCode,
              skuScan: line.sku,
              lotScan: line.lotCode,
              qty: line.remainingQty,
            },
            f.context(staff, 'inventory.update'),
          );
        await worker.withSystemJobContext(
          'allocation_relay',
          'outbox.read',
          (tx) => tx.$executeRaw`SELECT public.orca_pick_billing_relay()`,
        );
        const billingSource = await owner.outboxEvent.findFirstOrThrow({
          where: { aggregateId: saved.id, type: 'billing.service_requested' },
        });
        expect(billingSource.payload).toMatchObject({
          orderKind: 'WITHDRAWAL',
        });
        const billing = new BillingFacade(worker),
          fee = {
            tenantId,
            type: 'PICK_PACK_ORDER' as const,
            qty: '1',
            refType: 'ORDER',
            refId: saved.id,
          };
        expect(
          (await billing.record(fee, { sourceEventId: billingSource.id }))
            .amountVnd,
        ).toBe('1000');
        expect(
          (await billing.record(fee, { sourceEventId: billingSource.id }))
            .isReplay,
        ).toBe(true);
        expect(
          await owner.serviceUsageMeter.findMany({
            where: { tenantId, feeType: 'PICK_PACK_ORDER' },
          }),
        ).toEqual(usageBefore);
      } finally {
        await module.close();
      }
    }, 60000);

    it('rejects new intake while the seller exceeds operating credit', async () => {
      const f = await fixture();
      const module = await Test.createTestingModule({
        imports: [IntakeCatalogFixtureModule, OrdersModule],
      })
        .overrideProvider(PrismaService)
        .useValue(app)
        .compile();
      const sourceId = randomUUID();
      await owner.sellerLedgerEntry.create({
        data: {
          id: randomUUID(),
          tenantId,
          accountKind: 'OPERATING',
          entryType: 'ADJUST',
          signedAmountVnd: '-2000000',
          sourceType: 'SYNTHETIC_TEST',
          sourceId,
          componentKey: 'flow-debt',
          effectiveAt: await databaseNow(),
          postedAt: new Date(),
          evidenceRef: 'synthetic-only',
        },
      });
      try {
        await expect(
          module.get(OrdersService).ingest(
            {
              actorScope: 'TENANT',
              tenantId,
              sellerUserId: sellerOwner,
              action: 'orders.create',
            },
            randomUUID(),
            {
              externalOrderCode: randomUUID(),
              sourceChannel: 'synthetic-debt',
              recipientName: 'Synthetic recipient',
              recipientPhone: '0900000000',
              recipientAddress: 'Synthetic address',
              toProvinceCode: '01',
              toWardCode: '00001',
              codAmount: '100000',
              declaredValue: '100000',
              customerShippingFee: '0',
              shippingFeePayer: 'SENDER',
              items: [{ productId: f.product.id, qty: 1, unitPrice: '100000' }],
            },
          ),
        ).rejects.toMatchObject({ code: 'ORDERS.PAYMENT_REQUIRED' });
      } finally {
        await owner.sellerLedgerEntry.create({
          data: {
            id: randomUUID(),
            tenantId,
            accountKind: 'OPERATING',
            entryType: 'ADJUST',
            signedAmountVnd: '2000000',
            sourceType: 'SYNTHETIC_TEST',
            sourceId,
            componentKey: 'flow-debt-cleared',
            effectiveAt: await databaseNow(),
            postedAt: new Date(),
            evidenceRef: 'synthetic-only',
          },
        });
        await module.close();
      }
    });

    it.each([
      ['07:59', false, false],
      ['08:00', true, true],
      ['13:59', true, true],
      ['14:00', true, false],
      ['17:59', true, false],
      ['18:00', false, false],
    ] as const)(
      'SS-1305 keeps allocator and public calendar aligned at %s Vietnam time',
      async (time, eligible, sameDay) => {
        const f = await fixture(),
          order = await f.order(),
          at = new Date(`2026-10-20T${time}:00+07:00`);
        await owner.warehouse.update({
          where: { id: f.warehouse.id },
          data: {
            operatingStartMinute: 480,
            operatingEndMinute: 1080,
            cutoffMinute: 840,
          },
        });

        const [calendar] = await app.withOrcaContext(
          f.context(manager, 'warehouse.read'),
          (tx) => tx.$queryRaw<
            {
              value: {
                allocationEligible: boolean;
                sameDayHandoverEligible: boolean;
              };
            }[]
          >`
            SELECT public.orca_warehouse_calendar(${f.warehouse.id}::uuid, ${at}::timestamptz) AS value`,
        );
        const [allocationGate] = await worker.withSystemJobContext(
          'order_allocation',
          'inventory.update',
          (tx) => tx.$queryRaw<{ allowed: boolean }[]>`
            SELECT public.orca_allocation_warehouse_eligible(${f.warehouse.id}::uuid, ${at}::timestamptz) AS allowed`,
          { tenantId, jobId: order.id },
        );

        expect(calendar?.value).toMatchObject({
          allocationEligible: eligible,
          sameDayHandoverEligible: sameDay,
        });
        expect(allocationGate?.allowed).toBe(eligible);
        expect(
          await owner.fulfillmentOrder.count({
            where: { parentOrderId: order.id },
          }),
        ).toBe(0);
        expect(
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          }),
        ).toMatchObject({ onHandQty: 4, reservedQty: 0 });
      },
    );

    it('SS-1305 denies an unbound allocation job and keeps private calendar facts inaccessible', async () => {
      const f = await fixture();
      const [result] = await worker.withSystemJobContext(
        'order_allocation',
        'inventory.update',
        (tx) => tx.$queryRaw<{ allowed: boolean }[]>`
          SELECT public.orca_allocation_warehouse_eligible(${f.warehouse.id}::uuid, ${new Date('2026-10-20T10:00:00+07:00')}::timestamptz) AS allowed`,
        { tenantId, jobId: randomUUID() },
      );
      expect(result?.allowed).toBe(false);
      await expect(
        worker.$queryRaw`SELECT public.orca_warehouse_calendar_facts(${f.warehouse.id}::uuid,now())`,
      ).rejects.toThrow();
      await expect(
        app.$queryRaw`SELECT public.orca_allocation_warehouse_eligible(${f.warehouse.id}::uuid,now())`,
      ).rejects.toThrow();
    });

    it.each([
      'OUTSIDE_HOURS',
      'CLOSED_DAY',
      'NON_WORKING_DAY',
      'DOWNTIME',
    ] as const)(
      'SS-1305 leaves BACKORDER without physical effects when the only stocked warehouse has %s',
      async (reason) => {
        const f = await fixture(),
          order = await f.order(2),
          now = await databaseNow();
        const local = new Intl.DateTimeFormat('en-CA', {
          timeZone: f.warehouse.timeZone,
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).formatToParts(now);
        const part = (type: Intl.DateTimeFormatPartTypes) =>
          local.find((value) => value.type === type)?.value ?? '';
        const date = `${part('year')}-${part('month')}-${part('day')}`,
          minute = Number(part('hour')) * 60 + Number(part('minute'));
        if (reason === 'OUTSIDE_HOURS') {
          // Stay far from the actual minute, including tests around midnight.
          const opening = minute < 720 ? 1000 : 100;
          await owner.warehouse.update({
            where: { id: f.warehouse.id },
            data: {
              operatingStartMinute: opening,
              operatingEndMinute: opening + 30,
              cutoffMinute: opening + 15,
            },
          });
        } else if (reason === 'CLOSED_DAY') {
          await owner.warehouse.update({
            where: { id: f.warehouse.id },
            data: { closedDates: [date] },
          });
        } else if (reason === 'NON_WORKING_DAY') {
          const weekday = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
          await owner.warehouse.update({
            where: { id: f.warehouse.id },
            data: { workingDays: [weekday === 7 ? 1 : weekday + 1] },
          });
        } else {
          await owner.warehouseBlackout.create({
            data: {
              id: randomUUID(),
              warehouseId: f.warehouse.id,
              startAt: new Date(now.getTime() - 60_000),
              endAt: new Date(now.getTime() + 3_600_000),
              reason: 'Synthetic SS-1305 downtime',
            },
          });
        }

        await allocation.allocate(tenantId, order.id);

        expect(
          await owner.order.findUniqueOrThrow({ where: { id: order.id } }),
        ).toMatchObject({ status: 'BACKORDER' });
        expect(
          await owner.fulfillmentOrder.count({
            where: { parentOrderId: order.id },
          }),
        ).toBe(0);
        expect(
          await owner.inventoryReservation.count({
            where: { stockId: f.stock.id },
          }),
        ).toBe(0);
        expect(
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          }),
        ).toMatchObject({ onHandQty: 4, reservedQty: 0 });
      },
    );

    it('SS-1305 chooses an open alternate warehouse and retains its committed work after a calendar edit', async () => {
      const closed = await fixture(),
        open = await fixture(),
        order = await closed.order(2),
        now = await databaseNow();
      const hour = Number(
        new Intl.DateTimeFormat('en-GB', {
          timeZone: closed.warehouse.timeZone,
          hour: '2-digit',
          hourCycle: 'h23',
        }).format(now),
      );
      const opening = hour < 12 ? 1000 : 100;
      await owner.warehouse.update({
        where: { id: closed.warehouse.id },
        data: {
          operatingStartMinute: opening,
          operatingEndMinute: opening + 30,
          cutoffMinute: opening + 15,
        },
      });
      await owner.warehouse.update({
        where: { id: open.warehouse.id },
        data: { provinceCode: '79', wardCode: '26734', region: 'SOUTH' },
      });
      const alternate = await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId: open.warehouse.id,
          productId: closed.product.id,
          lotId: closed.lot.id,
          binId: open.bin.id,
          onHandQty: 4,
          stockState: 'SELLABLE',
          unitWeightG: 10,
          unitVolumeM3: '0.000001',
        },
      });

      await allocation.allocate(tenantId, order.id);
      await allocation.allocate(tenantId, order.id);

      const parcels = await owner.fulfillmentOrder.findMany({
        where: { parentOrderId: order.id },
      });
      expect(parcels).toHaveLength(1);
      expect(parcels[0]).toMatchObject({ warehouseId: open.warehouse.id });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: closed.stock.id },
        }),
      ).toMatchObject({ onHandQty: 4, reservedQty: 0 });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: alternate.id },
        }),
      ).toMatchObject({ onHandQty: 4, reservedQty: 2 });

      const localDate = new Intl.DateTimeFormat('en-CA', {
        timeZone: open.warehouse.timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(now);
      await owner.warehouse.update({
        where: { id: open.warehouse.id },
        data: { closedDates: [localDate] },
      });
      expect(
        await owner.fulfillmentOrder.findMany({
          where: { parentOrderId: order.id },
        }),
      ).toEqual(parcels);
      expect(
        await owner.inventoryReservation.count({
          where: { stockId: alternate.id, status: 'ACTIVE' },
        }),
      ).toBe(1);
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: alternate.id },
        }),
      ).toMatchObject({ onHandQty: 4, reservedQty: 2 });
    });

    it('raises review instead of renewing stock at a warehouse on a closed date', async () => {
      const f = await fixture(),
        order = await f.order(1);
      await allocation.allocate(tenantId, order.id);
      await expire(order.id);
      const localDate = new Intl.DateTimeFormat('en-CA', {
        timeZone: f.warehouse.timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
      await owner.warehouse.update({
        where: { id: f.warehouse.id },
        data: { closedDates: [localDate] },
      });
      await allocation.allocate(tenantId, order.id);
      expect(
        await owner.order.findUniqueOrThrow({ where: { id: order.id } }),
      ).toMatchObject({
        status: 'MANUAL_REVIEW',
        holdReason: 'RESERVATION_RENEWAL_REQUIRED',
      });
      expect(
        await owner.inventoryReservation.count({
          where: {
            fulfillmentOrder: { parentOrderId: order.id },
            status: 'ACTIVE',
          },
        }),
      ).toBe(0);
      expect(
        await owner.operationalException.count({
          where: { orderId: order.id, status: 'OPEN' },
        }),
      ).toBe(1);
    });
    it('excludes held parents and blocks a hold placed after assignment without stock effects', async () => {
      const f = await fixture(4),
        order = await f.order(1);
      await allocation.allocate(tenantId, order.id);
      await owner.order.update({
        where: { id: order.id },
        data: { status: 'ON_HOLD', holdReason: 'SYNTHETIC_REVIEW_HOLD' },
      });
      const waveInput = {
        clientScanId: randomUUID(),
        assigneeId: staff,
        cutoffAt: (await databaseNow()).toISOString(),
      };
      await expect(
        picking.createWave(waveInput, f.context(manager, 'execution.create')),
      ).rejects.toMatchObject({ code: 'PICK.NO_ELIGIBLE_LINES' });
      await owner.order.update({
        where: { id: order.id },
        data: { status: 'ALLOCATED', holdReason: null },
      });
      const result = await picking.createWave(
        waveInput,
        f.context(manager, 'execution.create'),
      );
      const waveId =
        result && typeof result === 'object' && !Array.isArray(result)
          ? result['waveId']
          : null;
      if (typeof waveId !== 'string') throw new Error('Missing wave');
      const view = await picking.lines(
        waveId,
        f.context(staff, 'execution.read'),
      );
      const line = view.lines[0];
      if (!line) throw new Error('Missing line');
      const scan = {
        clientScanId: randomUUID(),
        expectedVersion: line.version,
        binScan: line.binCode,
        skuScan: line.sku,
        lotScan: line.lotCode,
        qty: 1,
      };
      await owner.order.update({
        where: { id: order.id },
        data: { status: 'ON_HOLD', holdReason: 'SYNTHETIC_REVIEW_HOLD' },
      });
      await expect(
        picking.confirm(line.id, scan, f.context(staff, 'inventory.update')),
      ).rejects.toMatchObject({ code: 'PICK.ORDER_BLOCKED' });
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        }),
      ).toMatchObject({ onHandQty: 4, reservedQty: 1 });
      expect(
        await owner.pickConfirmation.count({
          where: { fulfillmentItemLotId: line.id },
        }),
      ).toBe(0);
      await owner.order.update({
        where: { id: order.id },
        data: { status: 'ALLOCATED', holdReason: null },
      });
      const confirmed = await picking.confirm(
        line.id,
        scan,
        f.context(staff, 'inventory.update'),
      );
      await owner.order.update({
        where: { id: order.id },
        data: { status: 'ON_HOLD', holdReason: 'SYNTHETIC_REVIEW_HOLD' },
      });
      expect(
        await picking.confirm(
          line.id,
          scan,
          f.context(staff, 'inventory.update'),
        ),
      ).toEqual(confirmed);
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: f.stock.id },
        }),
      ).toMatchObject({ onHandQty: 3, reservedQty: 0 });
    });
    it('pages a 501-line wave after approved substitution without losing audit history', async () => {
      const f = await fixture(1);
      const order = await f.order(1);
      await allocation.allocate(tenantId, order.id);
      const parcel = await owner.fulfillmentOrder.findFirstOrThrow({
        where: { parentOrderId: order.id },
      });
      const item = await owner.fulfillmentOrderItem.findFirstOrThrow({
        where: { fulfillmentOrderId: parcel.id },
      });
      await owner.orderItem.updateMany({
        where: { orderId: order.id },
        data: { qty: 500 },
      });
      await owner.fulfillmentOrderItem.update({
        where: { id: item.id },
        data: { qty: 500 },
      });
      const lots = Array.from({ length: 500 }, (_, index) => ({
        id: randomUUID(),
        tenantId,
        productId: f.product.id,
        lotCode: randomUUID(),
        firstReceivedAt: new Date(index === 499 ? '2026-02-01' : '2026-01-01'),
        status: 'SELLABLE' as const,
      }));
      await owner.productLot.createMany({ data: lots });
      // Seed the remaining valid held positions as fixture state, not a claim about bulk allocation performance.
      const positions = lots.map((l, index) => ({
        id: randomUUID(),
        tenantId,
        warehouseId: f.warehouse.id,
        productId: f.product.id,
        lotId: l.id,
        binId: f.bin.id,
        onHandQty: 1,
        reservedQty: index < 499 ? 1 : 0,
        stockState: 'SELLABLE' as const,
        unitWeightG: 10,
        unitVolumeM3: '0.000001',
      }));
      await owner.inventoryStock.createMany({ data: positions });
      const held = positions.slice(0, 499).map((s) => ({
        id: randomUUID(),
        tenantId,
        warehouseId: f.warehouse.id,
        productId: f.product.id,
        fulfillmentItemId: item.id,
        stockId: s.id,
        lotId: s.lotId,
        binId: s.binId,
        allocatedQty: 1,
        pickedQty: 0,
        returnedQty: 0,
      }));
      await owner.fulfillmentItemLot.createMany({ data: held });
      await owner.inventoryReservation.createMany({
        data: held.map((l) => ({
          id: randomUUID(),
          tenantId,
          warehouseId: f.warehouse.id,
          fulfillmentOrderId: parcel.id,
          productId: f.product.id,
          stockId: l.stockId,
          fulfillmentItemLotId: l.id,
          qty: 1,
          status: 'ACTIVE' as const,
          expiresAt: new Date(Date.now() + 1800000),
          operationKey: randomUUID(),
        })),
      });
      const waveId = randomUUID();
      await owner.pickWave.create({
        data: {
          id: waveId,
          warehouseId: f.warehouse.id,
          waveCode: randomUUID(),
          cutoffAt: await databaseNow(),
          status: 'ASSIGNED',
          createdByPlatformUserId: manager,
          assignedToPlatformUserId: staff,
        },
      });
      await owner.fulfillmentItemLot.updateMany({
        where: { fulfillmentItemId: item.id },
        data: { pickWaveId: waveId },
      });
      await owner.inventoryReservation.updateMany({
        where: { fulfillmentOrderId: parcel.id },
        data: {
          status: 'PICK_ASSIGNED',
          assignedAt: await databaseNow(),
          expiresAt: null,
        },
      });
      await owner.fulfillmentOrder.update({
        where: { id: parcel.id },
        data: { status: 'PICK_ASSIGNED' },
      });
      const before = await picking.lines(
        waveId,
        f.context(staff, 'execution.read'),
      );
      expect(before.lines).toHaveLength(500);
      const line = before.lines[0];
      if (!line) throw new Error('Missing line');
      const shortage = await picking.short(
        line.id,
        {
          clientScanId: randomUUID(),
          expectedVersion: line.version,
          observedQty: 0,
          reason: 'Synthetic review missing item',
          evidenceKey: `tenants/${tenantId}/warehouses/${f.warehouse.id}/pick-lines/${line.id}/${staff}/${randomUUID()}-68-${'a'.repeat(64)}.png`,
        },
        f.context(staff, 'inventory.update'),
      );
      const shortageId =
        shortage && typeof shortage === 'object' && !Array.isArray(shortage)
          ? shortage['shortageId']
          : null;
      if (typeof shortageId !== 'string') throw new Error('Missing shortage');
      await picking.replace(
        shortageId,
        {
          clientScanId: randomUUID(),
          reason: 'Synthetic review eligible replacement',
        },
        f.context(manager, 'execution.update'),
      );
      expect(
        await owner.fulfillmentItemLot.count({ where: { pickWaveId: waveId } }),
      ).toBe(501);
      const first = await picking.lines(
        waveId,
        f.context(staff, 'execution.read'),
      );
      expect(first.lines).toHaveLength(500);
      expect(first.nextCursor).not.toBeNull();
      if (!first.nextCursor) throw new Error('Missing continuation cursor');
      const last = await picking.lines(
        waveId,
        f.context(staff, 'execution.read'),
        first.nextCursor,
      );
      expect(last.lines).toHaveLength(1);
      expect(last.nextCursor).toBeNull();
      const all = [...first.lines, ...last.lines];
      expect(new Set(all.map((l) => l.id)).size).toBe(501);
      expect(all.find((l) => l.id === line.id)?.remainingQty).toBe(0);
      expect(all.reduce((sum, l) => sum + l.remainingQty, 0)).toBe(500);
      const replacement = all.find((l) => l.lotCode === lots[499]?.lotCode);
      if (!replacement)
        throw new Error('Missing replacement on paginated list');
      const confirmedReplacement = await picking.confirm(
        replacement.id,
        {
          clientScanId: randomUUID(),
          expectedVersion: replacement.version,
          binScan: replacement.binCode,
          skuScan: replacement.sku,
          lotScan: replacement.lotCode,
          qty: 1,
        },
        f.context(staff, 'inventory.update'),
      );
      expect(confirmedReplacement).toMatchObject({
        fulfillmentOrderId: parcel.id,
        fulfillmentStatus: 'PICKING',
        remainingQty: 0,
      });
      const replacementPosition = positions[499];
      if (!replacementPosition) throw new Error('Missing replacement position');
      expect(
        await owner.inventoryStock.findUniqueOrThrow({
          where: { id: replacementPosition.id },
        }),
      ).toMatchObject({ onHandQty: 0, reservedQty: 0 });
    });
    it('QA cost horizon ends at outbound eligibility cutoff', async () => {
      const f = await fixture(0);
      await owner.product.update({
        where: { id: f.product.id },
        data: {
          trackExpiry: true,
          shelfLifeDays: 365,
          minOutboundDays: 4,
          declaredCostVnd: '10000',
        },
      });
      const today = new Date(
        new Date().toLocaleDateString('en-CA', {
          timeZone: 'Asia/Ho_Chi_Minh',
        }) + 'T00:00:00Z',
      );
      const expiry = new Date(today.getTime() + 6 * 86400000);
      const lot = await owner.productLot.create({
        data: {
          id: randomUUID(),
          tenantId,
          productId: f.product.id,
          lotCode: randomUUID(),
          firstReceivedAt: new Date('2026-01-01'),
          manufacturedOn: new Date('2026-01-01'),
          expiresOn: expiry,
          status: 'SELLABLE',
        },
      });
      await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId: f.warehouse.id,
          productId: f.product.id,
          lotId: lot.id,
          binId: f.bin.id,
          onHandQty: 10,
          stockState: 'SELLABLE',
          unitWeightG: 10,
          unitVolumeM3: '0.000001',
        },
      });
      const order = await f.order(1);
      const rows = await worker.withSystemJobContext(
        'order_allocation',
        'inventory.update',
        (tx) =>
          workerModule
            .get(AllocationStockReader)
            .readCostInputs(tx, tenantId, new Date(), [f.product.id]),
        { tenantId, jobId: order.id },
      );
      const row = rows.find((r) => r.lotId === lot.id);
      expect(row?.remainingDays).toBe(2);
      for (const minimum of [5, 6]) {
        await owner.product.update({
          where: { id: f.product.id },
          data: { minOutboundDays: minimum },
        });
        const boundary = await worker.withSystemJobContext(
          'order_allocation',
          'inventory.update',
          (tx) =>
            workerModule
              .get(AllocationStockReader)
              .readCostInputs(tx, tenantId, new Date(), [f.product.id]),
          { tenantId, jobId: order.id },
        );
        expect(boundary.find((r) => r.lotId === lot.id)?.remainingDays).toBe(
          6 - minimum,
        );
      }
      await owner.product.update({
        where: { id: f.product.id },
        data: { trackExpiry: false },
      });
      const untracked = await worker.withSystemJobContext(
        'order_allocation',
        'inventory.update',
        (tx) =>
          workerModule
            .get(AllocationStockReader)
            .readCostInputs(tx, tenantId, new Date(), [f.product.id]),
        { tenantId, jobId: order.id },
      );
      expect(
        untracked.find((r) => r.lotId === lot.id)?.remainingDays,
      ).toBeNull();
    });
    it('migrates approved balanced rules once while preserving immutable history and other objectives', async () => {
      const migration = await readFile(
        resolve(
          __dirname,
          '../../../../../packages/db/prisma/migrations/20261118030000_balanced_delivery_tier/migration.sql',
        ),
        'utf8',
      );
      const body = migration
        .slice(migration.indexOf('DO $$'), migration.lastIndexOf('COMMIT;'))
        .trim();
      await owner.$transaction(
        async (tx) => {
          const records: {
            id: string;
            objective: 'BALANCED' | 'CHEAPEST';
            condition: Prisma.InputJsonObject;
          }[] = [];
          for (const objective of ['BALANCED', 'CHEAPEST'] as const) {
            const id = randomUUID();
            const condition = {
              kind: 'ALL',
              conditions: [
                {
                  kind: 'PREDICATE',
                  field: 'deliveryTier',
                  operator: 'EQ',
                  value: 'ECONOMY',
                },
              ],
            };
            await tx.routingRule.create({
              data: {
                id,
                name: 'Synthetic migration policy',
                kind: 'CARRIER',
                condition,
                action: {
                  carrierServiceId: randomUUID(),
                  fallbackServiceIds: [],
                },
                priority: 9999,
                ownershipScope: 'PLATFORM',
                currentVersion: 1,
              },
            });
            await tx.routingRuleVersion.create({
              data: {
                ruleId: id,
                version: 1,
                ownershipScope: 'PLATFORM',
                createdByPlatformUserId: admin,
                snapshot: {
                  definition: { condition },
                  operation: 'PUBLISH',
                  publishedVersion: 1,
                  isEnabled: true,
                },
              },
            });
            await tx.routingRule.update({
              where: { id },
              data: { publishedVersion: 1 },
            });
            await PrismaService.applyOrcaContext(tx, {
              actorScope: 'PLATFORM',
              platformUserId: admin,
              action: 'carrier_purchase.create',
            });
            const proposal = await tx.rateRuleProposal.create({
              data: {
                objective,
                basis: {},
                proposedRules: [],
                decisions: [],
                summary: {},
                scenarioCount: 1,
                createdByPlatformUserId: admin,
              },
            });
            await PrismaService.applyOrcaContext(tx, {
              actorScope: 'PLATFORM',
              platformUserId: admin,
              action: 'carrier_purchase.update',
            });
            await tx.rateRuleProposal.update({
              where: { id: proposal.id },
              data: {
                status: 'APPROVED',
                publishedRuleIds: [id],
                decidedByPlatformUserId: admin,
                decidedAt: new Date(),
                decisionNote: 'Synthetic approval',
              },
            });
            records.push({ id, objective, condition });
          }
          await tx.$executeRawUnsafe(body);
          await tx.$executeRawUnsafe(body);
          for (const record of records) {
            const rule = await tx.routingRule.findUniqueOrThrow({
              where: { id: record.id },
            });
            const versions = await tx.routingRuleVersion.findMany({
              where: { ruleId: record.id },
              orderBy: { version: 'asc' },
            });
            expect(versions[0]?.snapshot).toMatchObject({
              definition: { condition: record.condition },
            });
            expect(rule.publishedVersion).toBe(
              record.objective === 'BALANCED' ? 2 : 1,
            );
            expect(versions).toHaveLength(
              record.objective === 'BALANCED' ? 2 : 1,
            );
            if (record.objective === 'BALANCED')
              expect(rule.condition).toMatchObject({
                conditions: [{ value: 'BALANCED' }],
              });
            await tx.routingRule.update({
              where: { id: record.id },
              data: { isActive: false },
            });
          }
        },
        { timeout: 30000 },
      );
    });
    it('keeps historical total-cost explanations while new mixed policies use proximity', async () => {
      const a = await fixture(),
        b = await fixture(),
        order = await a.order();
      await owner.warehouse.update({
        where: { id: b.warehouse.id },
        data: { provinceCode: '48', wardCode: '20194', region: 'CENTRAL' },
      });
      await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId: b.warehouse.id,
          productId: a.product.id,
          lotId: a.lot.id,
          binId: b.bin.id,
          onHandQty: 4,
          stockState: 'SELLABLE',
          unitWeightG: 10,
          unitVolumeM3: '0.000001',
        },
      });
      const rule = jest
        .spyOn(workerModule.get(AllocationPolicyPort), 'evaluate')
        .mockImplementation(async () => ({
          strategy: 'NEAREST_WAREHOUSE',
          ruleId: null,
          ruleVersion: null,
        }));
      const prices = jest
        .spyOn(workerModule.get(AllocationCostPort), 'estimate')
        .mockImplementation(async (_tx, input) => ({
          sellVnd: input.warehouseId === a.warehouse.id ? '20000' : '33000',
          tariffVersionId: 'synthetic',
          lineId: 'synthetic',
        }));
      try {
        await allocation.allocate(tenantId, order.id);
      } finally {
        rule.mockRestore();
        prices.mockRestore();
      }
      const parcel = await owner.fulfillmentOrder.findFirstOrThrow({
        where: { parentOrderId: order.id },
      });
      const decision = await owner.dispatchDecision.findFirstOrThrow({
        where: { fulfillmentOrderId: parcel.id, kind: 'ALLOCATION' },
      });
      const projection = await app.withOrcaContext(
        {
          actorScope: 'TENANT',
          sellerUserId: sellerOwner,
          tenantId,
          action: 'orders.read',
        },
        (tx) =>
          tx.$queryRaw`SELECT * FROM public.orca_order_total_cost(${order.id}::uuid)`,
      );
      expect(prices).not.toHaveBeenCalled();
      expect(decision.snapshot).not.toHaveProperty('costSearch');
      expect(projection).toEqual([]);
      expect(decision.decisionReason).toBe('NEAREST_WAREHOUSE');
      await owner.dispatchDecision.create({
        data: {
          ...decision,
          snapshot: {
            ...(decision.snapshot as Prisma.InputJsonObject),
            costSearch: {
              ...((decision.snapshot as Prisma.InputJsonObject)
                .costSearch as Prisma.InputJsonObject),
              extraShippingFeeVnd: '17000',
              savedGoodsValueVnd: '81000',
            },
          },
          id: randomUUID(),
          decisionVersion: decision.decisionVersion + 1,
          decisionReason: 'TOTAL_COST',
        },
      });
      const historical = await app.withOrcaContext(
        {
          actorScope: 'TENANT',
          sellerUserId: sellerOwner,
          tenantId,
          action: 'orders.read',
        },
        (tx) =>
          tx.$queryRaw`SELECT * FROM public.orca_order_total_cost(${order.id}::uuid)`,
      );
      expect(historical).toEqual([
        {
          parcel_id: parcel.id,
          extra_shipping_fee_vnd: '17000',
          saved_goods_value_vnd: '81000',
        },
      ]);
    });

    it('exposes bookingFailed=true only on PACKED_AWAITING_LABEL parcels with latest FAILED outbound shipment under packing.read RLS', async () => {
      const f = await fixture(20);
      const foreign = await fixture(4);
      const carrier = await owner.carrier.create({
        data: { code: randomUUID(), name: 'Synthetic carrier' },
      });
      const service = await owner.carrierService.create({
        data: {
          carrierId: carrier.id,
          code: 'ROAD',
          name: 'Synthetic road',
          transportMode: 'ROAD',
          volumetricDivisor: 6000,
        },
      });
      const account = await owner.carrierAccount.create({
        data: {
          warehouseId: f.warehouse.id,
          carrierId: carrier.id,
          environment: 'SANDBOX',
          authType: 'API_TOKEN',
          encryptedCredentials: { synthetic: true },
          maskedPreview: 'synthetic',
          pickupMapping: {},
          status: 'CONNECTED',
          keyVersion: 'synthetic',
        },
      });
      await owner.standardShipmentStatus.upsert({
        where: { code: 'CREATED' },
        create: { code: 'CREATED', name: 'Created' },
        update: {},
      });

      const failedOrder = await f.order(2);
      const retryOrder = await f.order(2);
      const verifyingOrder = await f.order(2);
      const confirmedAfterFailOrder = await f.order(2);
      const cancelledOrder = await f.order(2);
      const returnOrder = await f.order(2);

      for (const order of [
        failedOrder,
        retryOrder,
        verifyingOrder,
        confirmedAfterFailOrder,
        cancelledOrder,
        returnOrder,
      ]) {
        await allocation.allocate(order.tenantId, order.id);
      }

      const wave = await picking.createWave(
        {
          clientScanId: randomUUID(),
          assigneeId: staff,
          cutoffAt: (await databaseNow()).toISOString(),
        },
        f.context(manager, 'execution.create'),
      );
      if (
        !wave ||
        typeof wave !== 'object' ||
        Array.isArray(wave) ||
        typeof wave['waveId'] !== 'string'
      )
        throw new Error('Wave missing');
      const waveId = wave['waveId'];

      const initialDetail = await picking.lines(
        waveId,
        f.context(staff, 'execution.read'),
      );
      expect(initialDetail.lines).toHaveLength(6);
      for (const line of initialDetail.lines) {
        expect(line).not.toHaveProperty('bookingFailed');
        await picking.confirm(
          line.id,
          {
            clientScanId: randomUUID(),
            expectedVersion: line.version,
            binScan: line.binCode,
            skuScan: line.sku,
            lotScan: line.lotCode,
            qty: line.remainingQty,
          },
          f.context(staff, 'inventory.update'),
        );
      }

      const packing = appModule.get(PackingService);
      const packOrder = async (orderId: string) => {
        const parcel = await owner.fulfillmentOrder.findFirstOrThrow({
          where: { parentOrderId: orderId },
        });
        const packDetail = await packing.detail(
          f.context(staff, 'packing.read'),
          parcel.id,
        );
        const packed = (await packing.pack(
          f.context(staff, 'packing.create'),
          parcel.id,
          {
            operationId: randomUUID(),
            expectedVersion: parcel.version,
            actualWeightG: 100,
            actualLengthCm: '10',
            actualWidthCm: '8',
            actualHeightCm: '5',
            contents: packDetail.items.map((i) => ({
              itemId: i.id,
              qty: i.qty,
            })),
            materials: [],
          },
        )) as { id: string };
        return { parcel, packingId: packed.id };
      };

      const failedPack = await packOrder(failedOrder.id);
      const retryPack = await packOrder(retryOrder.id);
      const verifyingPack = await packOrder(verifyingOrder.id);
      const confirmedPack = await packOrder(confirmedAfterFailOrder.id);
      const cancelledPack = await packOrder(cancelledOrder.id);
      const returnPack = await packOrder(returnOrder.id);

      const baseShipmentData = (
        parcelId: string,
        packingRecordId: string,
        overrides: Partial<Prisma.ShipmentUncheckedCreateInput>,
      ): Prisma.ShipmentUncheckedCreateInput => ({
        tenantId,
        warehouseId: f.warehouse.id,
        fulfillmentOrderId: parcelId,
        packingRecordId,
        carrierId: carrier.id,
        serviceId: service.id,
        carrierAccountId: account.id,
        chargeableWeightG: 100,
        shippingFee: '10000',
        status: 'CREATED',
        direction: 'OUTBOUND',
        bookingState: 'FAILED',
        active: false,
        bookingRef: randomUUID(),
        ratingSnapshot: { synthetic: true },
        dispatchSnapshot: { version: 1, packingVersion: 1 },
        ...overrides,
      });

      // 1) Confirmed booking failure: PACKED_AWAITING_LABEL + latest FAILED + no active outbound
      await owner.fulfillmentOrder.update({
        where: { id: failedPack.parcel.id },
        data: { status: 'PACKED_AWAITING_LABEL' },
      });
      await owner.shipment.create({
        data: baseShipmentData(failedPack.parcel.id, failedPack.packingId, {
          bookingState: 'FAILED',
          active: false,
        }),
      });

      // 2) Active retry after previous FAILED: must NOT show warning
      await owner.fulfillmentOrder.update({
        where: { id: retryPack.parcel.id },
        data: { status: 'PACKED_AWAITING_LABEL' },
      });
      await owner.shipment.create({
        data: baseShipmentData(retryPack.parcel.id, retryPack.packingId, {
          bookingState: 'FAILED',
          active: false,
          createdAt: new Date('2026-12-06T06:00:00Z'),
        }),
      });
      await owner.shipment.create({
        data: baseShipmentData(retryPack.parcel.id, retryPack.packingId, {
          bookingState: 'INTENT',
          active: true,
          createdAt: new Date('2026-12-06T06:05:00Z'),
        }),
      });

      // 3) Carrier verification in flight (LABEL_VERIFYING / UNKNOWN): must NOT show warning
      await owner.fulfillmentOrder.update({
        where: { id: verifyingPack.parcel.id },
        data: { status: 'LABEL_VERIFYING' },
      });
      await owner.shipment.create({
        data: baseShipmentData(
          verifyingPack.parcel.id,
          verifyingPack.packingId,
          {
            bookingState: 'UNKNOWN',
            active: true,
          },
        ),
      });

      // 4) Historical FAILED superseded by active CONFIRMED booking: must NOT show warning
      await owner.fulfillmentOrder.update({
        where: { id: confirmedPack.parcel.id },
        data: { status: 'LABEL_CREATED' },
      });
      await owner.shipment.create({
        data: baseShipmentData(
          confirmedPack.parcel.id,
          confirmedPack.packingId,
          {
            bookingState: 'FAILED',
            active: false,
            createdAt: new Date('2026-12-06T06:00:00Z'),
          },
        ),
      });
      await owner.shipment.create({
        data: baseShipmentData(
          confirmedPack.parcel.id,
          confirmedPack.packingId,
          {
            bookingState: 'CONFIRMED',
            active: true,
            trackingNumber: `GHN-${randomUUID().replaceAll('-', '').slice(0, 16)}`,
            createdAt: new Date('2026-12-06T06:05:00Z'),
          },
        ),
      });

      // 5) Cancelled parcel/shipment: must NOT show warning
      await owner.fulfillmentOrder.update({
        where: { id: cancelledPack.parcel.id },
        data: { status: 'CANCELLED' },
      });
      await owner.shipment.create({
        data: baseShipmentData(
          cancelledPack.parcel.id,
          cancelledPack.packingId,
          {
            bookingState: 'CANCELLED',
            active: false,
          },
        ),
      });

      // 6) RETURN direction FAILED shipment on PACKED_AWAITING_LABEL parcel: must NOT show warning
      await owner.fulfillmentOrder.update({
        where: { id: returnPack.parcel.id },
        data: { status: 'PACKED_AWAITING_LABEL' },
      });
      await owner.shipment.create({
        data: baseShipmentData(returnPack.parcel.id, returnPack.packingId, {
          direction: 'RETURN',
          bookingState: 'FAILED',
          active: false,
        }),
      });

      // Legacy read (includeBookingFailure = false) omits bookingFailed
      const legacy = await picking.lines(
        waveId,
        f.context(staff, 'execution.read'),
      );
      for (const l of legacy.lines) {
        expect(l).not.toHaveProperty('bookingFailed');
      }

      // Enriched read by assigned staff & warehouse manager
      for (const actorId of [staff, manager]) {
        const enriched = await picking.lines(
          waveId,
          f.context(actorId, 'execution.read'),
          undefined,
          false,
          false,
          undefined,
          true,
        );
        const byParcel = new Map(
          enriched.lines.map((l) => [l.fulfillmentOrderId, l]),
        );
        expect(byParcel.get(failedPack.parcel.id)).toMatchObject({
          bookingFailed: true,
        });
        expect(byParcel.get(failedPack.parcel.id)).not.toHaveProperty(
          'tenantId',
        );
        for (const otherParcelId of [
          retryPack.parcel.id,
          verifyingPack.parcel.id,
          confirmedPack.parcel.id,
          cancelledPack.parcel.id,
          returnPack.parcel.id,
        ]) {
          expect(byParcel.get(otherParcelId)).not.toHaveProperty(
            'bookingFailed',
          );
        }
      }

      // Cross-warehouse isolation: foreign warehouse context must reject
      await expect(
        picking.lines(
          waveId,
          foreign.context(staff, 'execution.read'),
          undefined,
          false,
          false,
          undefined,
          true,
        ),
      ).rejects.toMatchObject({ code: 'PICK.NOT_FOUND' });

      // Cross-seller filter: unrelated seller returns empty lines cleanly
      const otherSeller = await picking.lines(
        waveId,
        f.context(staff, 'execution.read'),
        undefined,
        false,
        false,
        randomUUID(),
        true,
      );
      expect(otherSeller.lines).toEqual([]);
    });
  },
);
