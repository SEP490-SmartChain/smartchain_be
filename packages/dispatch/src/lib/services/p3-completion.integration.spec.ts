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
  type CarrierRateQuoteService,
} from '@orca/catalog';
import { RatingCache } from '@orca/rating';
import { DispatchRuleReader, RuleEngine } from '@orca/rules';
import { ReturnWorkflowService, LotTraceService } from '@orca/inventory';
import { ShipmentLabelStorage } from '@orca/shared';
import {
  DispatchRepository,
  type DispatchJobData,
} from '../repositories/dispatch.repository';
import { DispatchService } from './dispatch.service';
import { CarrierPricingService } from './carrier-pricing.service';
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
      operator: DispatchRepository,
      service: DispatchService,
      breaker: RedisCarrierBreaker,
      cache: RatingCache;
    let tenantId: string,
      warehouseId: string,
      opsId: string,
      sellerId: string,
      serviceId: string,
      freightTariffVersionId: string,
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
            shippingFeeVnd: '19000',
            ...extra,
          }),
        },
      );
      expect(response.ok).toBe(true);
    }
    async function newReturn(): Promise<DispatchJobData> {
      const [source] = await owner.$queryRaw<
        { id: string; parcelId: string; productId: string }[]
      >`SELECT l.id,l.product_id AS "productId",i.fulfillment_order_id AS "parcelId" FROM fulfillment_item_lots l JOIN fulfillment_order_items i ON i.id=l.fulfillment_item_id WHERE l.tenant_id=${tenantId}::uuid AND l.warehouse_id=${warehouseId}::uuid AND l.picked_qty>=4 AND (SELECT coalesce(sum(r.requested_qty),0) FROM return_lines r WHERE r.fulfillment_item_lot_id=l.id)<l.picked_qty AND NOT EXISTS(SELECT 1 FROM putaway_tasks t JOIN pick_confirmations p ON p.id=t.pick_confirmation_id WHERE p.fulfillment_item_lot_id=l.id AND t.task_kind='PUTBACK') AND EXISTS(SELECT 1 FROM shipments s WHERE s.fulfillment_order_id=i.fulfillment_order_id AND s.direction='OUTBOUND' AND s.delivered_at>transaction_timestamp()-interval '7 days') ORDER BY l.id LIMIT 1`;
      if (!source) throw new Error('Source fixture required');
      // The inventory suite also leaves oversized manual-fallback fixtures; make this
      // partial-return source measurable to exercise automatic authorization end to end.
      await owner.product.update({
        where: { id: source.productId },
        data: { weightG: 100, lengthCm: 10, widthCm: 10, heightCm: 10 },
      });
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
      expect(r).toMatchObject({ status: 'AUTHORIZED', version: 1 });
      expect(
        await owner.returnOrder.findUniqueOrThrow({ where: { id: r.id } }),
      ).toMatchObject({
        autoAuthorizedAt: expect.any(Date),
        authorizedByPlatformUserId: null,
      });
      return { tenantId, packageId: r.id, returnOrderId: r.id };
    }
    /** Relay-compatible job reconstructed from the durable due row, exactly like DispatchRelay. */
    function relayJob(row: {
      tenantId: string;
      packingRecordId: string | null;
      returnOrderId: string | null;
    }): DispatchJobData {
      const packageId = row.returnOrderId ?? row.packingRecordId;
      if (!packageId) throw new Error('Due shipment identity required');
      return {
        tenantId: row.tenantId,
        packageId,
        ...(row.returnOrderId ? { returnOrderId: row.returnOrderId } : {}),
      };
    }
    const cancelContext = () => ({
      actorScope: 'PLATFORM' as const,
      platformUserId: opsId,
      warehouseId,
      action: 'shipment.update' as const,
    });
    async function dueRow(shipmentId: string) {
      return (await repository.due(1000)).find((row) => row.id === shipmentId);
    }
    async function mockCounter(key: string): Promise<number> {
      const response = await fetch(
        `${mock}/v1/counters?scenarioId=${scenario}`,
        { headers },
      );
      expect(response.ok).toBe(true);
      const counters = (await response.json()) as Record<string, string>;
      return Number(counters[key] ?? '0');
    }
    /** Real WAREHOUSE_STAFF principal assigned to the fixture warehouse. */
    async function warehouseStaffId(): Promise<string> {
      const role = await owner.role.upsert({
        where: { code: 'WAREHOUSE_STAFF' },
        create: { code: 'WAREHOUSE_STAFF', name: 'WAREHOUSE_STAFF' },
        update: {},
      });
      const id = randomUUID();
      await owner.platformUser.create({
        data: {
          id,
          email: `p3-c11-${id}@example.test`,
          passwordHash: 'synthetic-fixture-hash',
          fullName: 'C11 WAREHOUSE_STAFF',
          status: 'ACTIVE',
        },
      });
      await owner.platformUserRole.create({
        data: { platformUserId: id, roleId: role.id },
      });
      await owner.platformUserWarehouse.create({
        data: { platformUserId: id, warehouseId },
      });
      return id;
    }
    async function bookedReturn() {
      const job = await newReturn();
      await service.prepare(job);
      await service.process(job);
      const shipment = await repository.existing(job);
      if (!shipment) throw new Error('Reverse shipment required');
      return { job, shipment };
    }
    async function returnFixture(job: DispatchJobData) {
      const returnOrder = await owner.returnOrder.findUniqueOrThrow({
        where: { id: job.packageId },
      });
      const packing = await owner.packingRecord.findFirstOrThrow({
        where: {
          tenantId,
          warehouseId,
          fulfillmentOrderId: returnOrder.fulfillmentOrderId,
        },
        orderBy: { packedAt: 'desc' },
      });
      const account = await owner.carrierAccount.findFirstOrThrow({
        where: { warehouseId },
      });
      return { returnOrder, packing, account };
    }
    function fixtureSnapshot(
      packingVersion: number,
      accountId: string,
      carrierId: string,
    ) {
      return {
        version: 1 as const,
        packingVersion,
        contractId,
        freightTariffId: randomUUID(),
        freightLineId: randomUUID(),
        sellerFeeVnd: '15000',
        codVnd: '0',
        declaredValueVnd: '0',
        environment: 'SANDBOX' as const,
        candidates: [
          {
            accountId,
            carrierId,
            carrierCode: 'GHN',
            serviceId,
            serviceCode: '2',
            purchaseVnd: '19000',
            rateCardId: randomUUID(),
            rateCardVersion: 1,
            chargeableWeightG: 500,
          },
        ],
        ruleId: null,
        ruleVersion: null,
      };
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
      // Select the recall suite's seller/warehouse explicitly; other integration
      // suites also create newer returns without a recalled delivered lot.
      const [fixtureReturn] = await owner.$queryRaw<{ id: string }[]>`
        SELECT r.id FROM return_orders r
        WHERE r.authorized_by_platform_user_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM seller_contracts c WHERE c.tenant_id=r.tenant_id)
          AND EXISTS (
          SELECT 1 FROM product_lots l JOIN fulfillment_item_lots x ON x.lot_id=l.id
          WHERE l.status='RECALLED' AND l.tenant_id=r.tenant_id
            AND x.warehouse_id=r.origin_warehouse_id AND x.picked_qty>0
        ) ORDER BY r.created_at DESC, r.id DESC LIMIT 1`;
      if (!fixtureReturn) throw new Error('Recall workflow fixture required');
      const r = await owner.returnOrder.findUniqueOrThrow({
        where: { id: fixtureReturn.id },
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
      freightTariffVersionId = freight.id;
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
      );
      cache = new RatingCache(new ConfigService());
      breaker = new RedisCarrierBreaker(config);
      repository = new DispatchRepository(db);
      operator = new DispatchRepository(api);
      service = new DispatchService(
        repository,
        config,
        directory,
        new CarrierPricingService(
          config,
          directory,
          // No carrier network here: every connected account quotes one fixed API price.
          {
            quote: async () => ({
              quotedPriceVnd: 35000,
              deliveryDays: 2,
              isDeliverable: true,
              feeBreakdown: {},
            }),
          } as unknown as CarrierRateQuoteService,
          new DispatchRuleReader(db),
          new RuleEngine(),
        ),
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
      // API pricing charges the booking's actual fee (2026-11-18 decision),
      // while retaining the independent 35,000 prebooking quote in the snapshot.
      expect(shipment?.carrierChargedFeeVnd?.toFixed(0)).toBe('19000');
      expect(freight.amountVnd.toFixed(0)).toBe('19000');
      expect(shipment?.sellerFreightSnapshotVnd?.toFixed(0)).toBe('35000');
      expect(shipment?.dispatchSnapshot).toMatchObject({
        version: 2,
        sellerFeeVnd: '35000',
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
      const carrierCreatesBefore = await mockCounter('GHN:create');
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
      expect(row?.trackingNumber).toEqual(expect.any(String));
      expect(await mockCounter('GHN:create')).toBe(carrierCreatesBefore + 1);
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
          expectedVersion: 1,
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
    it('confirms a reverse waybill cancellation once, voids only the return freight and keeps the return case and stock untouched', async () => {
      await profile({ trackingIntervalMs: 60000 });
      const { job, shipment } = await bookedReturn();
      expect(shipment).toMatchObject({
        direction: 'RETURN',
        bookingState: 'CONFIRMED',
        active: true,
        returnOrderId: job.packageId,
      });
      const returnOrder = await owner.returnOrder.findUniqueOrThrow({
        where: { id: job.packageId },
      });
      const stockBefore = await owner.inventoryStock.aggregate({
        where: { tenantId },
        _sum: { onHandQty: true, reservedQty: true },
      });
      const ledgerBefore = await owner.sellerLedgerEntry.findMany({
        where: { tenantId, sourceType: 'BILLABLE_EVENT' },
        select: { id: true },
      });
      const freightBefore = await owner.billableEvent.findFirstOrThrow({
        where: {
          refType: 'RETURN_ORDER',
          refId: job.packageId,
          componentKey: 'return-freight',
        },
      });
      expect((await service.prepare(job)).id).toBe(shipment.id);
      expect(await operator.requestCancel(cancelContext(), shipment.id)).toBe(
        'REQUESTED',
      );
      expect(
        (await owner.shipment.findUniqueOrThrow({ where: { id: shipment.id } }))
          .bookingState,
      ).toBe('CANCEL_REQUESTED');
      expect(await operator.requestCancel(cancelContext(), shipment.id)).toBe(
        'ALREADY_REQUESTED',
      );
      const due = await dueRow(shipment.id);
      if (!due)
        throw new Error(
          'Cancellation intent not discoverable by the dispatch scan',
        );
      expect(due.returnOrderId).toBe(job.packageId);
      expect(due.packingRecordId).toBeTruthy();
      const relay = relayJob(due);
      expect(relay).toEqual({
        tenantId,
        packageId: job.packageId,
        returnOrderId: job.packageId,
      });
      // The cancellation fence owns the row: a booking claim cannot fall back onto it.
      expect(await repository.claim(job)).toBeNull();
      await service.process(relay);
      const cancelled = await owner.shipment.findUniqueOrThrow({
        where: { id: shipment.id },
      });
      expect(cancelled).toMatchObject({
        bookingState: 'CANCELLED',
        status: 'CANCELLED',
        active: false,
        failureCode: null,
      });
      expect(cancelled.cancelledAt).not.toBeNull();
      expect(await dueRow(shipment.id)).toBeUndefined();
      const reversals = await owner.freightFeeReversal.findMany({
        where: { shipmentId: shipment.id },
      });
      expect(reversals).toHaveLength(1);
      expect(reversals[0]).toMatchObject({
        billableEventId: freightBefore.id,
        reason: 'WAYBILL_CANCELLED',
      });
      expect(reversals[0]?.amountVnd.toFixed(0)).toBe(
        freightBefore.amountVnd.toFixed(0),
      );
      expect(
        (
          await owner.billableEvent.findUniqueOrThrow({
            where: { id: freightBefore.id },
          })
        ).amountVnd.toFixed(0),
      ).toBe(freightBefore.amountVnd.toFixed(0));
      expect(
        await owner.billableEvent.count({
          where: { refId: job.packageId, componentKey: 'return-freight' },
        }),
      ).toBe(1);
      expect(
        await owner.sellerLedgerEntry.findMany({
          where: { tenantId, sourceType: 'BILLABLE_EVENT' },
          select: { id: true },
        }),
      ).toEqual(ledgerBefore);
      const returnAfter = await owner.returnOrder.findUniqueOrThrow({
        where: { id: job.packageId },
      });
      expect(returnAfter).toMatchObject({
        status: returnOrder.status,
        arrivedAt: null,
        version: returnOrder.version,
      });
      expect(['AUTHORIZED', 'IN_TRANSIT']).toContain(returnAfter.status);
      expect(
        await owner.inventoryStock.aggregate({
          where: { tenantId },
          _sum: { onHandQty: true, reservedQty: true },
        }),
      ).toEqual(stockBefore);
      const attempts = await owner.dispatchAttempt.count({
        where: { tenantId, fulfillmentOrderId: shipment.fulfillmentOrderId },
      });
      await service.process(relay);
      await service.process(job);
      expect(
        await owner.shipment.findUniqueOrThrow({ where: { id: shipment.id } }),
      ).toMatchObject({ bookingState: 'CANCELLED', active: false });
      expect(
        await owner.freightFeeReversal.count({
          where: { shipmentId: shipment.id },
        }),
      ).toBe(1);
      expect(
        await owner.dispatchAttempt.count({
          where: { tenantId, fulfillmentOrderId: shipment.fulfillmentOrderId },
        }),
      ).toBe(attempts);
      expect(await operator.requestCancel(cancelContext(), shipment.id)).toBe(
        'ALREADY_CANCELLED',
      );
      await profile();
    });
    it('keeps an uncertain reverse cancellation active, replays a restart without effects and confirms exactly once after recovery', async () => {
      await profile({ trackingIntervalMs: 60000 });
      const { job, shipment } = await bookedReturn();
      const freight = await owner.billableEvent.findFirstOrThrow({
        where: {
          refType: 'RETURN_ORDER',
          refId: job.packageId,
          componentKey: 'return-freight',
        },
      });
      expect(await operator.requestCancel(cancelContext(), shipment.id)).toBe(
        'REQUESTED',
      );
      const due = await dueRow(shipment.id);
      if (!due)
        throw new Error(
          'Cancellation intent not discoverable by the dispatch scan',
        );
      const relay = relayJob(due);
      await profile({ errorRate: 1, trackingIntervalMs: 60000 });
      await service.process(relay);
      let row = await owner.shipment.findUniqueOrThrow({
        where: { id: shipment.id },
      });
      expect(row).toMatchObject({
        bookingState: 'CANCEL_UNKNOWN',
        active: true,
        verifyCount: 1,
        failureCode: 'DISPATCH.CARRIER_UNAVAILABLE',
      });
      expect(
        await owner.freightFeeReversal.count({
          where: { shipmentId: shipment.id },
        }),
      ).toBe(0);
      const attempts = await owner.dispatchAttempt.count({
        where: { tenantId, fulfillmentOrderId: shipment.fulfillmentOrderId },
      });
      // The unresolved row holds a retry lease: a restart tick must not duplicate the effect.
      await service.process(relay);
      row = await owner.shipment.findUniqueOrThrow({
        where: { id: shipment.id },
      });
      expect(row).toMatchObject({
        bookingState: 'CANCEL_UNKNOWN',
        active: true,
        verifyCount: 1,
      });
      expect(
        await owner.dispatchAttempt.count({
          where: { tenantId, fulfillmentOrderId: shipment.fulfillmentOrderId },
        }),
      ).toBe(attempts);
      expect(
        await owner.freightFeeReversal.count({
          where: { shipmentId: shipment.id },
        }),
      ).toBe(0);
      // A committed carrier cancellation whose response was lost stays uncertain and active.
      await owner.shipment.update({
        where: { id: shipment.id },
        data: { nextAttemptAt: new Date(0) },
      });
      await profile({
        timeoutRate: 1,
        timeoutMs: 50,
        timeoutStage: 'AFTER_COMMIT',
        trackingIntervalMs: 60000,
      });
      await service.process(relay);
      row = await owner.shipment.findUniqueOrThrow({
        where: { id: shipment.id },
      });
      expect(row).toMatchObject({
        bookingState: 'CANCEL_UNKNOWN',
        active: true,
        verifyCount: 2,
        failureCode: 'DISPATCH.CANCELLATION_OUTCOME_UNCERTAIN',
      });
      expect(
        await owner.freightFeeReversal.count({
          where: { shipmentId: shipment.id },
        }),
      ).toBe(0);
      // The carrier positively confirms on the replay: one CANCELLED transition, one reversal.
      await owner.shipment.update({
        where: { id: shipment.id },
        data: { nextAttemptAt: new Date(0) },
      });
      await profile({ trackingIntervalMs: 60000 });
      await service.process(relay);
      row = await owner.shipment.findUniqueOrThrow({
        where: { id: shipment.id },
      });
      expect(row).toMatchObject({
        bookingState: 'CANCELLED',
        status: 'CANCELLED',
        active: false,
      });
      const reversals = await owner.freightFeeReversal.findMany({
        where: { shipmentId: shipment.id },
      });
      expect(reversals).toHaveLength(1);
      expect(reversals[0]?.amountVnd.toFixed(0)).toBe(
        freight.amountVnd.toFixed(0),
      );
      expect(
        await owner.billableEvent.count({
          where: { refId: job.packageId, componentKey: 'return-freight' },
        }),
      ).toBe(1);
      await service.process(relay);
      expect(
        await owner.shipment.findUniqueOrThrow({ where: { id: shipment.id } }),
      ).toMatchObject({ bookingState: 'CANCELLED', active: false });
      expect(
        await owner.freightFeeReversal.count({
          where: { shipmentId: shipment.id },
        }),
      ).toBe(1);
      expect(await operator.requestCancel(cancelContext(), shipment.id)).toBe(
        'ALREADY_CANCELLED',
      );
      await profile();
    });
    it('refuses a reverse cancellation after the carrier started handover without reversing freight', async () => {
      await profile({ trackingIntervalMs: 100 });
      const { shipment } = await bookedReturn();
      const tracking = shipment.trackingNumber;
      if (!tracking) throw new Error('Confirmed reverse waybill required');
      // Let the simulator advance the waybill past CREATED so cancellation is a hard refusal.
      let carrierStatus = 'LABEL_CREATED';
      for (let n = 0; n < 100 && carrierStatus === 'LABEL_CREATED'; n++) {
        const response = await fetch(
          `${mock}/v1/tracking/${tracking}?scenarioId=${scenario}`,
          { headers },
        );
        if (response.ok) {
          const body = (await response.json()) as { status?: string };
          carrierStatus = body.status ?? carrierStatus;
        }
        if (carrierStatus === 'LABEL_CREATED') await delay(100);
      }
      expect(carrierStatus).not.toBe('LABEL_CREATED');
      expect(await operator.requestCancel(cancelContext(), shipment.id)).toBe(
        'REQUESTED',
      );
      const due = await dueRow(shipment.id);
      if (!due)
        throw new Error(
          'Cancellation intent not discoverable by the dispatch scan',
        );
      const relay = relayJob(due);
      await service.process(relay);
      let row = await owner.shipment.findUniqueOrThrow({
        where: { id: shipment.id },
      });
      expect(row).toMatchObject({
        bookingState: 'CONFIRMED',
        active: true,
        failureCode: 'DISPATCH.CANCELLATION_HANDOVER_STARTED',
      });
      const exception = {
        aggregateId: shipment.id,
        reasonCode: 'DISPATCH.CANCELLATION_HANDOVER_STARTED',
      };
      expect(
        await owner.freightFeeReversal.count({
          where: { shipmentId: shipment.id },
        }),
      ).toBe(0);
      expect(await owner.operationalException.count({ where: exception })).toBe(
        1,
      );
      // A deliberate re-request refuses again without duplicating the exception or reversal.
      expect(await operator.requestCancel(cancelContext(), shipment.id)).toBe(
        'REQUESTED',
      );
      await service.process(relay);
      row = await owner.shipment.findUniqueOrThrow({
        where: { id: shipment.id },
      });
      expect(row).toMatchObject({ bookingState: 'CONFIRMED', active: true });
      expect(
        await owner.freightFeeReversal.count({
          where: { shipmentId: shipment.id },
        }),
      ).toBe(0);
      expect(await owner.operationalException.count({ where: exception })).toBe(
        1,
      );
      await profile();
    });
    it('binds a cancel intent to its direction so an outbound job never claims the reverse waybill', async () => {
      const job = await newReturn();
      const fixture = await returnFixture(job);
      // Created first on purpose: the reverse row created below is the newest row for this packing
      // record, so a packing-only predicate would wrongly prefer the reverse waybill.
      const outbound = await owner.shipment.create({
        data: {
          id: randomUUID(),
          tenantId,
          fulfillmentOrderId: fixture.returnOrder.fulfillmentOrderId,
          warehouseId,
          packingRecordId: fixture.packing.id,
          carrierId: fixture.account.carrierId,
          serviceId,
          carrierAccountId: fixture.account.id,
          bookingRef: `orca-out-${randomUUID()}`,
          bookingState: 'CONFIRMED',
          direction: 'OUTBOUND',
          active: true,
          status: 'LABEL_CREATED',
          trackingNumber: `OUT-${randomUUID()}`,
          chargeableWeightG: 500,
          shippingFee: 0,
          purchaseExpectedFeeVnd: 0,
          sellerFreightSnapshotVnd: 15000,
          codAmountVnd: 0,
          ratingSnapshot: {},
          dispatchSnapshot: fixtureSnapshot(
            fixture.packing.version,
            fixture.account.id,
            fixture.account.carrierId,
          ),
        },
      });
      await service.prepare(job);
      await service.process(job);
      const reverse = await repository.existing(job);
      if (!reverse) throw new Error('Reverse shipment required');
      expect(reverse.packingRecordId).toBe(fixture.packing.id);
      expect(await operator.requestCancel(cancelContext(), reverse.id)).toBe(
        'REQUESTED',
      );
      const outboundJob: DispatchJobData = {
        tenantId,
        packageId: fixture.packing.id,
      };
      expect(await repository.hasCancelIntent(outboundJob)).toBe(false);
      expect(await repository.hasCancelIntent(job)).toBe(true);
      const outboundClaim = await repository.claimCancel(outboundJob);
      expect(outboundClaim?.lease.shipment.id).toBe(outbound.id);
      expect(outboundClaim?.lease.shipment.direction).toBe('OUTBOUND');
      const reverseClaim = await repository.claimCancel(job);
      expect(reverseClaim?.lease.shipment.id).toBe(reverse.id);
      expect(reverseClaim?.lease.shipment.direction).toBe('RETURN');
      await owner.shipment.update({
        where: { id: outbound.id },
        data: {
          leaseToken: null,
          leaseUntil: null,
          bookingState: 'CONFIRMED',
          active: false,
        },
      });
      await owner.shipment.update({
        where: { id: reverse.id },
        data: { leaseToken: null, leaseUntil: null },
      });
    });
    it('still cancels an outbound waybill through packing correlation and voids outbound freight once', async () => {
      const job = await newReturn();
      const fixture = await returnFixture(job);
      // One active OUTBOUND booking per fulfillment order is a database invariant.
      await owner.shipment.updateMany({
        where: {
          fulfillmentOrderId: fixture.returnOrder.fulfillmentOrderId,
          direction: 'OUTBOUND',
          active: true,
        },
        data: { active: false, bookingState: 'CONFIRMED' },
      });
      const outbound = await owner.shipment.create({
        data: {
          id: randomUUID(),
          tenantId,
          fulfillmentOrderId: fixture.returnOrder.fulfillmentOrderId,
          warehouseId,
          packingRecordId: fixture.packing.id,
          carrierId: fixture.account.carrierId,
          serviceId,
          carrierAccountId: fixture.account.id,
          bookingRef: `orca-out-${randomUUID()}`,
          bookingState: 'CONFIRMED',
          direction: 'OUTBOUND',
          active: true,
          status: 'LABEL_CREATED',
          trackingNumber: `OUT-${randomUUID()}`,
          chargeableWeightG: 500,
          shippingFee: 0,
          purchaseExpectedFeeVnd: 0,
          sellerFreightSnapshotVnd: 15000,
          codAmountVnd: 0,
          ratingSnapshot: {},
          dispatchSnapshot: fixtureSnapshot(
            fixture.packing.version,
            fixture.account.id,
            fixture.account.carrierId,
          ),
        },
      });
      const freight = await owner.billableEvent.create({
        data: {
          id: randomUUID(),
          tenantId,
          feeType: 'FREIGHT',
          refType: 'PACKING_RECORD',
          refId: fixture.packing.id,
          componentKey: 'outbound-freight',
          eventAt: new Date(),
          tariffVersionRef: freightTariffVersionId,
          freightTariffVersionId,
          quantity: '1',
          unit: 'PARCEL',
          unitPriceVnd: '19000',
          amountVnd: '19000',
          calculationSnapshot: {},
        },
      });
      await owner.fulfillmentOrder.update({
        where: { id: fixture.returnOrder.fulfillmentOrderId },
        data: { status: 'LABEL_CREATED' },
      });
      expect(await operator.requestCancel(cancelContext(), outbound.id)).toBe(
        'REQUESTED',
      );
      const outboundJob: DispatchJobData = {
        tenantId,
        packageId: fixture.packing.id,
      };
      const claimed = await repository.claimCancel(outboundJob);
      expect(claimed?.lease.shipment.id).toBe(outbound.id);
      if (!claimed) throw new Error('Outbound cancellation claim required');
      // Re-check under the packing-bound RLS job before calling the carrier.
      // Using the shipment ID here loses access to the lease and leaves cancellation pending.
      await expect(repository.cancelStillEligible(claimed.lease)).resolves.toBe(
        true,
      );
      await repository.cancelConfirmed(
        outboundJob,
        claimed.lease,
        claimed.attemptId,
      );
      expect(
        await owner.shipment.findUniqueOrThrow({ where: { id: outbound.id } }),
      ).toMatchObject({
        bookingState: 'CANCELLED',
        status: 'CANCELLED',
        active: false,
      });
      const reversals = await owner.freightFeeReversal.findMany({
        where: { shipmentId: outbound.id },
      });
      expect(reversals).toHaveLength(1);
      expect(reversals[0]).toMatchObject({
        billableEventId: freight.id,
        reason: 'WAYBILL_CANCELLED',
      });
      expect(reversals[0]?.amountVnd.toFixed(0)).toBe(
        freight.amountVnd.toFixed(0),
      );
      expect(
        (
          await owner.billableEvent.findUniqueOrThrow({
            where: { id: freight.id },
          })
        ).amountVnd.toFixed(0),
      ).toBe('19000');
    });
    it('supersedes a reverse cancel when the return arrives before the carrier call, without carrier effect or reversal', async () => {
      await profile({ trackingIntervalMs: 60000 });
      const { job, shipment } = await bookedReturn();
      const returnOrder = await owner.returnOrder.findUniqueOrThrow({
        where: { id: job.packageId },
      });
      expect(returnOrder.status).toBe('AUTHORIZED');
      expect(await operator.requestCancel(cancelContext(), shipment.id)).toBe(
        'REQUESTED',
      );
      // Warehouse physically receives the parcel after the operator request but before the worker.
      const returns = new ReturnWorkflowService(api, { now: () => new Date() });
      await returns.arrive(
        job.packageId,
        {
          operationId: randomUUID(),
          expectedVersion: returnOrder.version,
          parcelScan: job.packageId,
        },
        {
          actorScope: 'PLATFORM',
          platformUserId: await warehouseStaffId(),
          warehouseId,
          action: 'return_receipt.update',
        },
      );
      const arrived = await owner.returnOrder.findUniqueOrThrow({
        where: { id: job.packageId },
      });
      expect(arrived.status).toBe('ARRIVED');
      expect(arrived.arrivedAt).not.toBeNull();
      const carrierCancelsBefore = await mockCounter('GHN:cancel');
      expect(await service.cancel(job)).toBe('SKIPPED');
      const superseded = await owner.shipment.findUniqueOrThrow({
        where: { id: shipment.id },
      });
      expect(superseded).toMatchObject({
        bookingState: 'CONFIRMED',
        status: 'LABEL_CREATED',
        active: true,
        failureCode: 'DISPATCH.CANCEL_SUPERSEDED_BY_ARRIVAL',
      });
      // Arrival wins: no carrier cancellation, no freight reversal, one operator exception.
      expect(await mockCounter('GHN:cancel')).toBe(carrierCancelsBefore);
      expect(
        await owner.freightFeeReversal.count({
          where: { shipmentId: shipment.id },
        }),
      ).toBe(0);
      expect(
        await owner.billableEvent.count({
          where: { refId: job.packageId, componentKey: 'return-freight' },
        }),
      ).toBe(1);
      const exception = {
        aggregateId: shipment.id,
        reasonCode: 'DISPATCH.CANCEL_SUPERSEDED_BY_ARRIVAL',
      };
      expect(await owner.operationalException.count({ where: exception })).toBe(
        1,
      );
      // A restart tick must not multiply the exception, the carrier call or the reversal.
      await service.process(job);
      expect(await owner.operationalException.count({ where: exception })).toBe(
        1,
      );
      expect(
        await owner.freightFeeReversal.count({
          where: { shipmentId: shipment.id },
        }),
      ).toBe(0);
      expect(await mockCounter('GHN:cancel')).toBe(carrierCancelsBefore);
      await profile();
    });
    it('recovers an exhausted uncertain cancellation through an explicit retry that resets the bounded counter', async () => {
      await profile({ trackingIntervalMs: 60000 });
      const { job, shipment } = await bookedReturn();
      const freight = await owner.billableEvent.findFirstOrThrow({
        where: {
          refType: 'RETURN_ORDER',
          refId: job.packageId,
          componentKey: 'return-freight',
        },
      });
      expect(await operator.requestCancel(cancelContext(), shipment.id)).toBe(
        'REQUESTED',
      );
      const exhausted = await owner.shipment.update({
        where: { id: shipment.id },
        data: {
          bookingState: 'CANCEL_UNKNOWN',
          verifyCount: 5,
          nextAttemptAt: new Date(Date.now() + 3600000),
        },
      });
      // The bounded relay predicate (verify_count < 5) excludes an exhausted uncertainty.
      expect(await dueRow(shipment.id)).toBeUndefined();
      expect(await operator.requestCancel(cancelContext(), shipment.id)).toBe(
        'RETRY_SCHEDULED',
      );
      const retried = await owner.shipment.findUniqueOrThrow({
        where: { id: shipment.id },
      });
      expect(retried.verifyCount).toBe(0);
      expect(retried.version).toBeGreaterThan(exhausted.version);
      expect(retried.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now());
      const due = await dueRow(shipment.id);
      if (!due)
        throw new Error('Explicit retry not discoverable by the dispatch scan');
      const relay = relayJob(due);
      const carrierCancelsBefore = await mockCounter('GHN:cancel');
      await service.process(relay);
      const confirmed = await owner.shipment.findUniqueOrThrow({
        where: { id: shipment.id },
      });
      expect(confirmed).toMatchObject({
        bookingState: 'CANCELLED',
        status: 'CANCELLED',
        active: false,
      });
      expect(await mockCounter('GHN:cancel')).toBe(carrierCancelsBefore + 1);
      const reversals = await owner.freightFeeReversal.findMany({
        where: { shipmentId: shipment.id },
      });
      expect(reversals).toHaveLength(1);
      expect(reversals[0]?.amountVnd.toFixed(0)).toBe(
        freight.amountVnd.toFixed(0),
      );
      expect(
        await owner.billableEvent.count({
          where: { refId: job.packageId, componentKey: 'return-freight' },
        }),
      ).toBe(1);
      await profile();
    });
  },
);
