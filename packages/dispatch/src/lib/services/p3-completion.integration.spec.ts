import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { PrismaService } from '@orca/db';
import {
  CredentialCrypto,
  CarrierEndpointResolver,
  DispatchCarrierDirectory,
  RatingCatalogueService,
} from '@orca/catalog';
import { RatingService, RatingCache, TariffRepository } from '@orca/rating';
import { DispatchRuleReader, RuleEngine } from '@orca/rules';
import { ReturnWorkflowService, LotTraceService } from '@orca/inventory';
import { ShipmentLabelStorage } from '@orca/shared';
import {
  DispatchRepository,
  type DispatchJobData,
} from '../repositories/dispatch.repository';
import { DispatchService } from './dispatch.service';
import { Mock3plCarrierBookingClient } from '../adapters/mock3pl-carrier-booking.client';
import { AxiosCarrierBookingHttpClient } from '../adapters/axios-carrier-booking.client';
import { RedisCarrierBreaker } from '../adapters/redis-carrier-breaker';
const enabled =
  process.env['P3_COMPLETION'] === '1' &&
  process.env['ORCA_DISPOSABLE_DB'] === '1';
class PrivateLabels extends ShipmentLabelStorage {
  readonly values = new Map<string, Uint8Array>();
  async put(key: string, value: Uint8Array) {
    this.values.set(key, value);
  }
  async get(key: string) {
    return this.values.get(key) ?? new Uint8Array();
  }
}
(enabled ? describe : describe.skip)(
  'P3 reverse dispatch using restricted PostgreSQL, Redis and HTTP simulator',
  () => {
    jest.setTimeout(60000);
    let owner: PrismaClient,
      db: PrismaService,
      api: PrismaService,
      repository: DispatchRepository,
      service: DispatchService,
      breaker: RedisCarrierBreaker,
      cache: RatingCache;
    let tenantId: string,
      warehouseId: string,
      opsId: string,
      sellerId: string,
      serviceId: string,
      contractId: string;
    const labels = new PrivateLabels(),
      scenario = `p3-${randomUUID()}`,
      mock = process.env['DISPATCH_ACCEPTANCE_MOCK3PL_URL'] ?? '';
    const headers = {
      'x-mock-token': 'p3-local-test-only',
      'content-type': 'application/json',
    };
    const policy = {
      version: 1,
      divisor: 5000,
      roundingGram: 500,
      returnFeeVnd: '500',
      declaredValuePpm: 0,
    };
    async function profile(extra: Record<string, unknown> = {}) {
      const response = await fetch(
        `${mock}/v1/carriers/GHN/profile?scenarioId=${scenario}`,
        {
          method: 'PUT',
          headers,
          body: JSON.stringify({
            errorRate: 0,
            timeoutRate: 0,
            returnRate: 0,
            trackingIntervalMs: 100,
            ...extra,
          }),
        },
      );
      expect(response.ok).toBe(true);
    }
    async function newReturn(): Promise<DispatchJobData> {
      const [source] = await owner.$queryRaw<
        { id: string; parcelId: string }[]
      >`SELECT l.id,i.fulfillment_order_id AS "parcelId" FROM fulfillment_item_lots l JOIN fulfillment_order_items i ON i.id=l.fulfillment_item_id WHERE l.tenant_id=${tenantId}::uuid AND l.warehouse_id=${warehouseId}::uuid AND l.picked_qty>=4 AND (SELECT coalesce(sum(r.requested_qty),0) FROM return_lines r WHERE r.fulfillment_item_lot_id=l.id)<l.picked_qty AND NOT EXISTS(SELECT 1 FROM putaway_tasks t JOIN pick_confirmations p ON p.id=t.pick_confirmation_id WHERE p.fulfillment_item_lot_id=l.id AND t.task_kind='PUTBACK') AND EXISTS(SELECT 1 FROM shipments s WHERE s.fulfillment_order_id=i.fulfillment_order_id AND s.direction='OUTBOUND' AND s.delivered_at>transaction_timestamp()-interval '7 days') ORDER BY l.id LIMIT 1`;
      if (!source) throw new Error('Source fixture required');
      const returns = new ReturnWorkflowService(api, { now: () => new Date() });
      const r = await returns.request(
        {
          operationId: randomUUID(),
          fulfillmentOrderId: source.parcelId,
          reason: 'Synthetic return for full integration',
          pickup: {
            name: 'Synthetic sender',
            phone: '0900000001',
            address: 'Synthetic pickup address',
            provinceCode: '01',
            wardCode: '00001',
          },
          lines: [{ fulfillmentItemLotId: source.id, qty: 1 }],
        },
        {
          actorScope: 'TENANT',
          tenantId,
          sellerUserId: sellerId,
          warehouseId,
          action: 'returns.create',
        },
      );
      await returns.authorize(
        r.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          parcel: { weightG: 500, lengthCm: 10, widthCm: 10, heightCm: 10 },
        },
        {
          actorScope: 'PLATFORM',
          platformUserId: opsId,
          warehouseId,
          action: 'returns.update',
        },
      );
      return { tenantId, packageId: r.id, returnOrderId: r.id };
    }
    beforeAll(async () => {
      for (const key of [
        'BILLING_TEST_OWNER_URL',
        'BILLING_TEST_APP_URL',
        'BILLING_TEST_WORKER_URL',
      ]) {
        const u = new URL(process.env[key] ?? '');
        if (u.hostname !== '127.0.0.1' || !u.pathname.endsWith('_test'))
          throw new Error('Disposable connections required');
      }
      owner = new PrismaClient({
        datasourceUrl: process.env['BILLING_TEST_OWNER_URL'],
      });
      api = new PrismaService({
        datasourceUrl: process.env['BILLING_TEST_APP_URL'],
      });
      db = new PrismaService({
        datasourceUrl: process.env['BILLING_TEST_WORKER_URL'],
      });
      const r = await owner.returnOrder.findFirstOrThrow({
        where: { authorizedByPlatformUserId: { not: null } },
        orderBy: { createdAt: 'desc' },
      });
      tenantId = r.tenantId;
      warehouseId = r.originWarehouseId;
      opsId = r.authorizedByPlatformUserId ?? '';
      sellerId = (await owner.user.findFirstOrThrow({ where: { tenantId } }))
        .id;
      await owner.warehouse.update({
        where: { id: warehouseId },
        data: {
          contactName: 'Synthetic warehouse',
          contactPhone: '0900000000',
          contactEmail: 'warehouse@example.test',
          region: 'NORTH',
        },
      });
      const carrier = await owner.carrier.upsert({
        where: { code: 'GHN' },
        create: { id: randomUUID(), code: 'GHN', name: 'Synthetic GHN' },
        update: {},
      });
      const svc = await owner.carrierService.create({
        data: {
          id: randomUUID(),
          carrierId: carrier.id,
          code: '2',
          name: 'Synthetic regular',
          transportMode: 'ROAD',
          volumetricDivisor: 5000,
        },
      });
      serviceId = svc.id;
      const config = new ConfigService({
        CARRIER_ENVIRONMENT: 'SANDBOX',
        CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
        CREDENTIAL_ENCRYPTION_KEY_VERSION: 'p3',
        DISPATCH_DEFAULT_SERVICE_ID: serviceId,
        DISPATCH_ADDRESS_MAPPING_JSON: JSON.stringify({
          '01:00001': {
            newAddress: true,
            provinceName: 'Synthetic province',
            wardName: 'Synthetic ward',
          },
        }),
        DISPATCH_MOCK3PL_URL: mock,
        DISPATCH_MOCK3PL_TOKEN: 'p3-local-test-only',
        DISPATCH_MOCK3PL_SCENARIO: scenario,
        REDIS_URL: process.env['REDIS_URL'],
      });
      const crypto = new CredentialCrypto(config);
      await owner.carrierAccount.create({
        data: {
          id: randomUUID(),
          warehouseId,
          carrierId: carrier.id,
          environment: 'SANDBOX',
          status: 'CONNECTED',
          authType: 'API_TOKEN',
          encryptedCredentials: {
            ...crypto.encrypt({
              apiToken: 'synthetic-carrier-only',
              shopId: '1',
            }),
          },
          keyVersion: 'p3',
          maskedPreview: 'synthetic',
          pickupMapping: { shop_id: '1' },
        },
      });
      await owner.carrierZone.create({
        data: {
          id: randomUUID(),
          carrierId: carrier.id,
          fromProvince: '01',
          toProvince: '01',
          zone: 'SYNTHETIC',
          etaDays: 2,
        },
      });
      const rate = await owner.carrierRateCard.create({
        data: {
          id: randomUUID(),
          groupId: randomUUID(),
          carrierId: carrier.id,
          serviceId,
          zone: 'SYNTHETIC',
          status: 'DRAFT',
          baseWeightG: 1000,
          basePrice: '10000',
          stepWeightG: 500,
          stepPrice: '1000',
          effectiveAt: new Date('2026-01-01'),
          roundingPolicy: policy,
        },
      });
      await owner.carrierRateCard.update({
        where: { id: rate.id },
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
      await owner.sellerFreightTariffLine.create({
        data: {
          id: randomUUID(),
          tariffVersionId: freight.id,
          direction: 'RETURN',
          laneCode: 'INTRA_PROVINCE',
          minWeightG: 0,
          basePriceVnd: '15000',
          stepWeightG: 500,
          stepPriceVnd: '1000',
          roundingPolicy: { ...policy, includedWeightG: 1000 },
        },
      });
      await owner.sellerFreightTariffVersion.update({
        where: { id: freight.id },
        data: { status: 'PUBLISHED' },
      });
      const old = await owner.sellerContract.findFirstOrThrow({
        where: { tenantId },
      });
      const contract = await owner.sellerContract.create({
        data: {
          id: randomUUID(),
          tenantId,
          contractKind: 'CUSTOM',
          agreementVersionRef: 'Synthetic full P3',
          planVersionId: old.planVersionId,
          serviceTariffVersionId: old.serviceTariffVersionId,
          freightTariffVersionId: freight.id,
          status: 'CONFIRMED',
          confirmedByPlatformUserId: old.confirmedByPlatformUserId,
          confirmedAt: new Date(),
          signedEvidenceKey: 'synthetic-contract',
          effectiveFrom: new Date('2026-01-01'),
          depositRequiredVnd: '0',
          creditLimitVnd: '1000000',
          claimCapVnd: '0',
        },
      });
      contractId = contract.id;
      await owner.tenant.update({
        where: { id: tenantId },
        data: { currentContractId: contract.id },
      });
      config.set(
        'DISPATCH_VOLUME_CONTEXT_JSON',
        JSON.stringify({ [contract.id]: 0 }),
      );
      const directory = new DispatchCarrierDirectory(
          db,
          crypto,
          new CarrierEndpointResolver(db),
          config,
        ),
        catalogue = new RatingCatalogueService(db);
      cache = new RatingCache(new ConfigService());
      breaker = new RedisCarrierBreaker(config);
      repository = new DispatchRepository(db);
      service = new DispatchService(
        repository,
        config,
        new RatingService(
          new TariffRepository(db, catalogue),
          catalogue,
          config,
          cache,
        ),
        directory,
        new DispatchRuleReader(db),
        new RuleEngine(),
        breaker,
        new Mock3plCarrierBookingClient(
          new AxiosCarrierBookingHttpClient(),
          config,
        ),
        labels,
      );
      await profile();
    });
    afterAll(async () => {
      await breaker?.onModuleDestroy();
      cache?.onModuleDestroy();
      await owner?.$disconnect();
      await api?.$disconnect();
      await db?.$disconnect();
    });
    it('authorizes, rates, creates a reverse waybill and private label once without changing the delivered child', async () => {
      const job = await newReturn();
      const original = await owner.returnOrder.findUniqueOrThrow({
        where: { id: job.packageId },
      });
      const child = await owner.fulfillmentOrder.findUniqueOrThrow({
        where: { id: original.fulfillmentOrderId },
      });
      const [one, two] = await Promise.all([
        service.prepare(job),
        service.prepare(job),
      ]);
      expect(one.id).toBe(two.id);
      await service.process(job);
      await service.process(job);
      const shipment = await repository.existing(job);
      expect(shipment).toMatchObject({
        direction: 'RETURN',
        bookingState: 'CONFIRMED',
        codAmountVnd: expect.anything(),
        returnOrderId: job.packageId,
      });
      expect(shipment?.codAmountVnd?.toFixed(0)).toBe('0');
      expect(shipment?.trackingNumber).toMatch(/^GHN-/);
      expect(shipment?.labelUrl && labels.values.has(shipment.labelUrl)).toBe(
        true,
      );
      expect(
        await owner.fulfillmentOrder.findUnique({
          where: { id: child.id },
          select: { status: true, version: true },
        }),
      ).toEqual({ status: child.status, version: child.version });
      expect(
        await owner.billableEvent.count({
          where: {
            refType: 'RETURN_ORDER',
            refId: job.packageId,
            componentKey: 'return-freight',
          },
        }),
      ).toBe(1);
      const freight = await owner.billableEvent.findFirstOrThrow({
        where: { refId: job.packageId, componentKey: 'return-freight' },
      });
      const debits = await owner.sellerLedgerEntry.findMany({
        where: { tenantId, sourceType: 'BILLABLE_EVENT', sourceId: freight.id },
      });
      expect(debits).toHaveLength(1);
      expect(debits[0]?.signedAmountVnd.toFixed(0)).toBe(
        freight.amountVnd.negated().toFixed(0),
      );
      expect(debits[0]?.evidenceRef).toBe(job.packageId);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: job.packageId, type: 'return.reverse_booked' },
        }),
      ).toBe(1);
      expect(
        await owner.shipment.count({
          where: { returnOrderId: job.packageId, active: true },
        }),
      ).toBe(1);
      await db.withOrcaContext(
        { ...repository.context(job), action: 'shipment.update' },
        async (tx) => {
          await tx.$executeRaw`SELECT public.orca_reverse_tracking_failure(${shipment?.id}::uuid)`;
          await tx.$executeRaw`SELECT public.orca_reverse_tracking_failure(${shipment?.id}::uuid)`;
          await tx.$executeRaw`SELECT public.orca_reverse_tracking_apply(${shipment?.id}::uuid,'LABEL_CREATED',${shipment?.createdAt}::timestamptz,'label')`;
          await tx.$executeRaw`SELECT public.orca_reverse_tracking_failure(${shipment?.id}::uuid)`;
        },
      );
      expect((await repository.existing(job))?.trackingFailures).toBe(1);
      expect(
        await owner.operationalException.count({
          where: {
            returnOrderId: job.packageId,
            reasonCode: 'RETURN_TRACKING_UNAVAILABLE',
          },
        }),
      ).toBe(0);
      let update = await service.track(job);
      for (let n = 0; n < 50 && update.status !== 'DELIVERED'; n++) {
        await delay(100);
        update = await service.track(job);
      }
      expect(update.status).toBe('DELIVERED');
      await db.withOrcaContext(
        { ...repository.context(job), action: 'shipment.update' },
        (tx) =>
          tx.$executeRaw`SELECT public.orca_reverse_tracking_apply(${shipment?.id}::uuid,${update.status},${update.eventTime}::timestamptz,${update.eventCode})`,
      );
      const after = await repository.existing(job);
      expect(after?.status).toBe('DELIVERED');
      expect(
        (
          await owner.returnOrder.findUniqueOrThrow({
            where: { id: job.packageId },
          })
        ).arrivedAt,
      ).toBeNull();
      await db.withOrcaContext(
        { ...repository.context(job), action: 'shipment.update' },
        (tx) =>
          tx.$executeRaw`SELECT public.orca_reverse_tracking_apply(${shipment?.id}::uuid,${update.status},${update.eventTime}::timestamptz,${update.eventCode})`,
      );
      expect(
        await owner.outboxEvent.count({
          where: {
            aggregateId: job.packageId,
            type: 'return.tracking_changed',
          },
        }),
      ).toBe(1);
    });
    it('recovers a committed carrier timeout by reference without creating a second waybill', async () => {
      const job = await newReturn();
      await profile({
        timeoutRate: 1,
        timeoutMs: 9000,
        timeoutStage: 'AFTER_COMMIT',
      });
      await service.process(job);
      let row = await repository.existing(job);
      expect(row?.bookingState).toBe('UNKNOWN');
      expect(row?.active).toBe(true);
      await owner.shipment.update({
        where: { id: row?.id },
        data: { nextAttemptAt: new Date(0) },
      });
      await service.process(job);
      row = await repository.existing(job);
      expect(row?.bookingState).toBe('CONFIRMED');
      expect(
        await owner.dispatchAttempt.count({
          where: { bookingRef: `orca-r-${job.packageId}` },
        }),
      ).toBe(1);
      expect(
        await owner.billableEvent.count({
          where: { refId: job.packageId, componentKey: 'return-freight' },
        }),
      ).toBe(1);
      await profile();
    });
    it('denies a forged seller/source and does not let outbound lookup adopt a reverse shipment', async () => {
      const job = await newReturn();
      await expect(
        service.prepare({ ...job, tenantId: randomUUID() }),
      ).rejects.toThrow();
      await expect(
        service.prepare({ ...job, returnOrderId: undefined }),
      ).rejects.toThrow();
      expect(
        await owner.shipment.count({ where: { returnOrderId: job.packageId } }),
      ).toBe(0);
      expect(contractId).toBeTruthy();
    });

    it('does not book after physical receipt and keeps internal consumer state private after bootstrap', async () => {
      const job = await newReturn(),
        returns = new ReturnWorkflowService(api, { now: () => new Date() });
      const actor = (
        await owner.pickConfirmation.findFirstOrThrow({ where: { tenantId } })
      ).pickedByPlatformUserId;
      await returns.arrive(
        job.packageId,
        {
          operationId: randomUUID(),
          expectedVersion: 2,
          parcelScan: job.packageId,
        },
        {
          actorScope: 'PLATFORM',
          platformUserId: actor,
          warehouseId,
          action: 'return_receipt.update',
        },
      );
      await expect(service.prepare(job)).rejects.toThrow();
      expect(
        await owner.shipment.count({ where: { returnOrderId: job.packageId } }),
      ).toBe(0);
      await owner.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE app_user`;
        await PrismaService.applyOrcaContext(tx, {
          actorScope: 'TENANT',
          sellerUserId: sellerId,
          tenantId,
          warehouseId,
          action: 'returns.read',
        });
        expect(
          await tx.$queryRaw`SELECT * FROM warehouse_return_notices`,
        ).toEqual([]);
        expect(await tx.$queryRaw`SELECT * FROM return_event_receipts`).toEqual(
          [],
        );
        expect(await tx.$queryRaw`SELECT * FROM return_event_failures`).toEqual(
          [],
        );
      });
    });
    it('queues source-bound customer notices once per recalled delivered parcel and denies Manager', async () => {
      const [row] = await owner.$queryRaw<
        { id: string; version: number }[]
      >`SELECT l.id,l.version FROM product_lots l WHERE l.tenant_id=${tenantId}::uuid AND l.status='RECALLED' AND EXISTS(SELECT 1 FROM fulfillment_item_lots x JOIN fulfillment_order_items i ON i.id=x.fulfillment_item_id JOIN shipments s ON s.fulfillment_order_id=i.fulfillment_order_id WHERE x.lot_id=l.id AND x.warehouse_id=${warehouseId}::uuid AND x.picked_qty>0 AND s.direction='OUTBOUND' AND s.delivered_at IS NOT NULL) LIMIT 1`;
      if (!row) throw new Error('Recall source fixture required');
      const trace = new LotTraceService(api),
        context = {
          actorScope: 'PLATFORM' as const,
          platformUserId: opsId,
          warehouseId,
          action: 'recall.update' as const,
        };
      const input = { operationId: randomUUID(), expectedVersion: row.version };
      const result = await trace.notify(row.id, input, context);
      expect(result.queued).toBeGreaterThan(0);
      expect(await trace.notify(row.id, input, context)).toEqual(result);
      const next = await trace.notify(
        row.id,
        { ...input, operationId: randomUUID() },
        context,
      );
      expect(next.queued).toBe(0);
      await expect(
        trace.notify(
          row.id,
          { ...input, operationId: randomUUID() },
          {
            ...context,
            platformUserId:
              (
                await owner.returnLine.findFirstOrThrow({
                  where: { reviewedByPlatformUserId: { not: null } },
                })
              ).reviewedByPlatformUserId ?? '',
          },
        ),
      ).rejects.toThrow();
    });
  },
);
