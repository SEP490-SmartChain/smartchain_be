import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@prisma/client';

import { BillingFacade } from '@orca/billing';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import {
  AsnArrivalService,
  ReceiptCountService,
  ReceiptEvidenceService,
  ReceiptInspectionService,
  ReceiptReviewService,
  ReceiptDiscrepancyService,
  ReceiptCartonService,
  ReceiptBillingProducerService,
} from '@orca/inventory';

function testUrl(name: string): string {
  const value = process.env[name];
  if (
    !value ||
    process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
    !new URL(value).pathname.endsWith('_test') ||
    !['localhost', '127.0.0.1'].includes(new URL(value).hostname)
  )
    throw new Error('Explicit loopback disposable *_test database required.');
  return value;
}
const enabled = Boolean(process.env['INVENTORY_TEST_WORKER_URL']);
jest.setTimeout(30000);
(enabled ? describe : describe.skip)(
  'SS-1073 physical receipt through restricted carton billing',
  () => {
    let owner: PrismaClient, app: PrismaService, worker: PrismaService;
    let cartons: ReceiptCartonService,
      producer: ReceiptBillingProducerService,
      billing: BillingFacade;
    let manager: string, staff: string, admin: string;
    const warehouseId = randomUUID(),
      foreignWarehouse = randomUUID();
    const now = new Date(),
      clock = { now: () => now };
    const context = (
      actor = manager,
      action: OrcaRlsContext['action'] = 'asn_review.create',
      warehouse = warehouseId,
    ): OrcaRlsContext => ({
      actorScope: 'PLATFORM',
      platformUserId: actor,
      warehouseId: warehouse,
      action,
    });
    async function principal(code: string) {
      const id = randomUUID();
      await owner.platformUser.create({
        data: {
          id,
          email: `${id}@example.test`,
          fullName: code,
          passwordHash: 'synthetic-test-only',
          status: 'ACTIVE',
        },
      });
      const role = await owner.role.findUniqueOrThrow({ where: { code } });
      await owner.platformUserRole.create({
        data: { platformUserId: id, roleId: role.id },
      });
      return id;
    }
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: testUrl('INVENTORY_TEST_OWNER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: testUrl('INVENTORY_TEST_APP_URL') } },
      });
      worker = new PrismaService({
        datasources: { db: { url: testUrl('INVENTORY_TEST_WORKER_URL') } },
      });
      for (const db of [app, worker])
        expect(
          await db.$queryRaw`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`,
        ).toEqual([{ rolsuper: false, rolbypassrls: false }]);
      [manager, staff, admin] = await Promise.all([
        principal('WAREHOUSE_MANAGER'),
        principal('WAREHOUSE_STAFF'),
        principal('ORCA_ADMIN'),
      ]);
      await owner.warehouse.createMany({
        data: [warehouseId, foreignWarehouse].map((id) => ({
          id,
          code: id,
          name: 'Carton test warehouse',
          address: 'Test street',
          provinceCode: '01',
          wardCode: '001',
          latitude: 21,
          longitude: 105,
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
          dailyCapacity: 1000,
        })),
      });
      await owner.platformUserWarehouse.createMany({
        data: [manager, staff].map((id) => ({
          platformUserId: id,
          warehouseId,
        })),
      });
      cartons = new ReceiptCartonService(app, clock);
      producer = new ReceiptBillingProducerService(worker);
      billing = new BillingFacade(worker);
    });
    afterAll(async () => {
      await Promise.all([
        owner?.$disconnect(),
        app?.$disconnect(),
        worker?.$disconnect(),
      ]);
    });

    async function fixture(allowance = '0', units = 10, approve = true) {
      const tenantId = randomUUID();
      await owner.tenant.create({
        data: { id: tenantId, slug: tenantId, name: 'Synthetic carton seller' },
      });
      const seller = await owner.user.create({
        data: {
          tenantId,
          email: `${tenantId}@example.test`,
          fullName: 'Synthetic owner',
          passwordHash: 'synthetic-test-only',
          status: 'ACTIVE',
        },
      });
      const role = await owner.role.findUniqueOrThrow({
        where: { code: 'SELLER_OWNER' },
      });
      await owner.userRole.create({
        data: { userId: seller.id, tenantId, roleId: role.id },
      });
      const subscription = await owner.subscriptionPlan.create({
        data: {
          code: tenantId,
          name: 'Carton allowance',
          orderQuota: 0,
          apiCallQuota: 0,
        },
      });
      const plan = await owner.servicePlanVersion.create({
        data: {
          planId: subscription.id,
          versionNo: 1,
          monthlyFeeVnd: '7000000',
          salesOrderAllowance: 0,
          storageAllowanceM3: '1',
          warehouseAllowance: 1,
          includedServices: { inboundCartonAllowance: allowance },
          effectiveFrom: new Date('2026-01-01'),
          publishedByPlatformUserId: admin,
        },
      });
      const tariff = await owner.serviceTariffVersion.create({
        data: {
          code: tenantId,
          versionNo: 1,
          effectiveFrom: new Date('2026-01-01'),
          status: 'DRAFT',
          publishedByPlatformUserId: admin,
        },
      });
      await owner.serviceTariffLine.createMany({
        data: [
          { feeType: 'PICK_PACK_ORDER', unit: 'ORDER', unitPriceVnd: '8000' },
          { feeType: 'INBOUND_CARTON', unit: 'CARTON', unitPriceVnd: '20000' },
          { feeType: 'STORAGE_M3_DAY', unit: 'M3_DAY', unitPriceVnd: '1000' },
        ].map((line) => ({
          ...line,
          tariffVersionId: tariff.id,
          lowerBound: '0',
          roundingPolicy: { version: 1, rounding: 'CEIL_VND' },
        })),
      });
      await owner.serviceTariffVersion.update({
        where: { id: tariff.id },
        data: { status: 'PUBLISHED' },
      });
      const freight = await owner.sellerFreightTariffVersion.create({
        data: {
          code: tenantId,
          versionNo: 1,
          effectiveFrom: new Date('2026-01-01'),
          status: 'PUBLISHED',
          referenceBasis: {},
        },
      });
      const contract = await owner.sellerContract.create({
        data: {
          tenantId,
          contractKind: 'CUSTOM',
          agreementVersionRef: 'synthetic-ss1073',
          planVersionId: plan.id,
          serviceTariffVersionId: tariff.id,
          freightTariffVersionId: freight.id,
          status: 'CONFIRMED',
          confirmedByPlatformUserId: admin,
          confirmedAt: new Date('2026-01-01'),
          signedEvidenceKey: 'synthetic-proof',
          effectiveFrom: new Date('2026-01-01'),
          depositRequiredVnd: '0',
          creditLimitVnd: '5000000',
          claimCapVnd: '1000000',
        },
      });
      await owner.tenant.update({
        where: { id: tenantId },
        data: { currentContractId: contract.id },
      });
      const product = await owner.product.create({
        data: {
          tenantId,
          sku: tenantId,
          name: 'Carton SKU',
          weightG: 100,
          lengthCm: '10',
          widthCm: '10',
          heightCm: '10',
          declaredValue: '10000',
        },
      });
      const asn = await owner.inboundShipment.create({
        data: {
          tenantId,
          warehouseId,
          asnCode: tenantId,
          cartonCount: 999,
          status: 'SUBMITTED',
          submittedAt: now,
          cartonLabelRefs: [],
          createdByUserId: seller.id,
        },
      });
      const line = await owner.inboundLine.create({
        data: {
          tenantId,
          warehouseId,
          inboundShipmentId: asn.id,
          productId: product.id,
          lineNo: 1,
          declaredQty: 10,
        },
      });
      const receipt = await new AsnArrivalService(app, clock).checkIn(
        asn.id,
        1,
        context(staff, 'asn_arrival.create'),
      );
      const evidence = new ReceiptEvidenceService(
        app,
        {
          signUpload: async () => ({
            method: 'PUT',
            uploadUrl: 'https://storage.example.test/image',
            expiresInSeconds: 900,
            headers: { 'Content-Type': 'image/png' },
          }),
          verify: async () => undefined,
          signDownload: async () => ({
            downloadUrl: 'https://storage.example.test/private',
            expiresInSeconds: 300,
          }),
        },
        { consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }) },
        clock,
      );
      const media = await evidence.presign(
        asn.id,
        null,
        {
          operationKey: randomUUID(),
          expectedRound: 1,
          contentType: 'image/png',
          fileSizeBytes: 68,
          sha256: 'a'.repeat(64),
        },
        context(staff, 'asn_evidence.create'),
      );
      await evidence.confirm(
        asn.id,
        null,
        media.evidence.id,
        context(staff, 'asn_evidence.update'),
      );
      const counted = await new ReceiptCountService(app, clock).record(
        asn.id,
        {
          operationKey: randomUUID(),
          expectedVersion: 1,
          inboundLineId: line.id,
          receivedQty: units,
          lots: units > 0 ? [{ lotCode: tenantId, receivedQty: units }] : [],
        },
        context(staff, 'asn_count.create'),
      );
      if (counted.lots[0])
        await new ReceiptInspectionService(app, clock).propose(
          asn.id,
          counted.lots[0].recordId,
          {
            operationKey: randomUUID(),
            expectedVersion: 2,
            acceptedQty: units,
            quarantinedQty: 0,
            rejectedQty: 0,
            reasonCode: 'NONE',
            reason: '',
            photoIds: [],
          },
          context(staff, 'asn_qc.create'),
        );
      if (units !== 10)
        await new ReceiptDiscrepancyService(app, clock).report(
          asn.id,
          {
            operationKey: randomUUID(),
            expectedVersion: units > 0 ? 3 : 2,
            inboundLineId: line.id,
            discrepancyType: 'SHORT',
            reason: 'Physical shortage confirmed',
          },
          context(staff, 'asn_discrepancy.create'),
        );
      const reviewService = new ReceiptReviewService(app, clock);
      const state = await reviewService.get(
        asn.id,
        context(manager, 'asn_review.read'),
      );
      const review = await reviewService.decide(
        asn.id,
        {
          operationKey: randomUUID(),
          expectedVersion: state.receiptVersion,
          decision: approve ? 'APPROVE' : 'RETURN',
          reason: 'Reviewed physical evidence',
          inspectionIds: state.inspectionIds,
          discrepancyIds: state.discrepancyIds,
        },
        context(),
      );
      const input = (quantity = 3) => ({
        operationKey: randomUUID(),
        expectedVersion: review.receiptVersion,
        actualCartonCount: quantity,
        reason: 'Counted sealed physical cartons',
      });
      return {
        tenantId,
        asnId: asn.id,
        receiptId: receipt.receiptId,
        review,
        input,
        contract,
        tariff,
      };
    }
    type Fixture = Awaited<ReturnType<typeof fixture>>;
    async function sourceFor(f: Fixture) {
      return owner.outboxEvent.findFirstOrThrow({
        where: { tenantId: f.tenantId, type: 'inbound.cartons_confirmed' },
      });
    }
    async function postFee(f: Fixture) {
      const source = await sourceFor(f);
      await producer.produce(source.id, f.tenantId);
      const intent = await owner.outboxEvent.findFirstOrThrow({
        where: { tenantId: f.tenantId, type: 'billing.service_requested' },
      });
      return billing.record(
        {
          tenantId: f.tenantId,
          type: 'INBOUND_CARTON',
          qty: String(
            (await cartons.get(f.asnId, context(staff, 'asn_review.read')))
              .confirmation?.actualCartonCount,
          ),
          refType: 'RECEIPT_CARTONS',
          refId: intent.aggregateId,
        },
        { sourceEventId: intent.id },
      );
    }
    it.each([
      ['below', '5', 3, '0'],
      ['at', '3', 3, '0'],
      ['above', '2', 3, '20000'],
    ] as const)(
      'prices actual cartons %s allowance, never declared cartons or SKU units',
      async (_, allowance, quantity, amount) => {
        const f = await fixture(allowance);
        const result = await cartons.confirm(
          f.asnId,
          f.input(quantity),
          context(),
        );
        expect(Object.keys(result).sort()).toEqual([
          'actualCartonCount',
          'confirmedAt',
          'id',
          'reason',
          'reviewId',
        ]);
        expect((await postFee(f)).amountVnd).toBe(amount);
        expect(
          (
            await owner.serviceUsageMeter.findFirstOrThrow({
              where: { tenantId: f.tenantId, feeType: 'INBOUND_CARTON' },
            })
          ).quantity.toString(),
        ).toBe(String(quantity));
      },
    );
    it('replays exact confirmation and concurrent source delivery without multiplying fees', async () => {
      const f = await fixture('2'),
        command = f.input();
      const confirmed = await cartons.confirm(f.asnId, command, context());
      expect(
        await cartons.confirm(
          f.asnId,
          { ...command, expectedVersion: 1 },
          context(),
        ),
      ).toEqual(confirmed);
      await expect(
        cartons.confirm(
          f.asnId,
          { ...command, actualCartonCount: 4 },
          context(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.CARTONS_CONFLICT' });
      await expect(
        cartons.confirm(f.asnId, f.input(), context()),
      ).rejects.toMatchObject({ code: 'INBOUND.CARTONS_CONFLICT' });
      const source = await sourceFor(f);
      expect(
        (
          await Promise.all([
            producer.produce(source.id, f.tenantId),
            producer.produce(source.id, f.tenantId),
          ])
        ).filter(Boolean),
      ).toHaveLength(1);
      expect(
        await owner.outboxEvent.count({
          where: { tenantId: f.tenantId, type: 'billing.service_requested' },
        }),
      ).toBe(1);
      const fees = await Promise.all([postFee(f), postFee(f)]);
      expect(fees.map((r) => r.amountVnd)).toEqual(['20000', '20000']);
      expect(fees.filter((r) => r.isReplay)).toHaveLength(1);
      const components = await owner.billableEvent.findMany({
        where: { tenantId: f.tenantId },
        orderBy: { componentKey: 'asc' },
      });
      expect(
        components.map((row) => [
          row.componentKey,
          row.quantity.toString(),
          row.amountVnd.toFixed(0),
        ]),
      ).toEqual([
        ['service-charge-v1', '1', '20000'],
        ['service-included-v1', '2', '0'],
      ]);
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(1);
    });
    it('fails stale revision and RETURN without writing evidence or a billing source', async () => {
      for (const approve of [true, false]) {
        const f = await fixture('0', 10, approve);
        await expect(
          cartons.confirm(
            f.asnId,
            { ...f.input(), expectedVersion: 1 },
            context(),
          ),
        ).rejects.toMatchObject({ code: 'INBOUND.CARTONS_CONFLICT' });
        if (!approve)
          await expect(
            cartons.confirm(f.asnId, f.input(), context()),
          ).rejects.toMatchObject({ code: 'INBOUND.CARTONS_CONFLICT' });
        expect(
          await owner.receiptCartonConfirmation.count({
            where: { tenantId: f.tenantId },
          }),
        ).toBe(0);
      }
    });
    it('enforces Staff read versus Manager confirmation, assignment and financial field privacy', async () => {
      const f = await fixture();
      await expect(
        cartons.confirm(f.asnId, f.input(), context(staff)),
      ).rejects.toBeDefined();
      await expect(
        cartons.confirm(f.asnId, f.input(), context(admin)),
      ).rejects.toBeDefined();
      await expect(
        cartons.confirm(
          f.asnId,
          f.input(),
          context(manager, 'asn_review.create', foreignWarehouse),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.CARTONS_NOT_FOUND' });
      const originalCommand = f.input();
      await cartons.confirm(f.asnId, originalCommand, context());
      const read = await cartons.get(
        f.asnId,
        context(staff, 'asn_review.read'),
      );
      expect(read.canConfirm).toBe(false);
      expect(JSON.stringify(read)).not.toMatch(
        /tenantId|contractId|billingSource|unitPrice|amountVnd|operationKey|payloadHash/,
      );
      await owner.platformUserWarehouse.deleteMany({
        where: {
          platformUserId: manager,
          warehouseId,
        },
      });
      try {
        await expect(
          cartons.confirm(f.asnId, originalCommand, context()),
        ).rejects.toBeDefined();
      } finally {
        await owner.platformUserWarehouse.create({
          data: { platformUserId: manager, warehouseId },
        });
      }
    });
    it('permits an empty physical receipt to confirm zero without a financial intent', async () => {
      const f = await fixture('0', 0);
      await cartons.confirm(f.asnId, f.input(0), context());
      const source = await sourceFor(f);
      expect(await producer.produce(source.id, f.tenantId)).toBe(true);
      expect(
        await owner.outboxEvent.count({
          where: { tenantId: f.tenantId, type: 'billing.service_requested' },
        }),
      ).toBe(0);
      const nonempty = await fixture();
      await expect(
        cartons.confirm(nonempty.asnId, nonempty.input(0), context()),
      ).rejects.toMatchObject({ code: 'INBOUND.CARTONS_CONFLICT' });
    });
    it('commits only one confirmation when competing operations arrive together', async () => {
      const f = await fixture();
      const results = await Promise.allSettled([
        cartons.confirm(f.asnId, f.input(3), context()),
        cartons.confirm(f.asnId, f.input(4), context()),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
      expect(
        await owner.receiptCartonConfirmation.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: { tenantId: f.tenantId, type: 'inbound.cartons_confirmed' },
        }),
      ).toBe(1);
    });
    it('rolls back confirmation when there is no historical contract source', async () => {
      const f = await fixture();
      await owner.tenant.update({
        where: { id: f.tenantId },
        data: { currentContractId: null },
      });
      await expect(
        cartons.confirm(f.asnId, f.input(), context()),
      ).rejects.toMatchObject({ code: 'INBOUND.CARTONS_CONFLICT' });
      expect(
        await owner.receiptCartonConfirmation.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(0);
      expect(
        await owner.outboxEvent.count({
          where: { tenantId: f.tenantId, type: 'inbound.cartons_confirmed' },
        }),
      ).toBe(0);
    });
    it('retains original contract identity and event time when the worker is delayed', async () => {
      const f = await fixture('2');
      const confirmation = await cartons.confirm(f.asnId, f.input(), context());
      await owner.tenant.update({
        where: { id: f.tenantId },
        data: { currentContractId: null },
      });
      const source = await sourceFor(f);
      await producer.produce(source.id, f.tenantId);
      const intent = await owner.outboxEvent.findFirstOrThrow({
        where: { tenantId: f.tenantId, type: 'billing.service_requested' },
      });
      expect(intent.payload).toMatchObject({
        contractId: f.contract.id,
        eventAt: confirmation.confirmedAt.toISOString(),
        qty: '3',
      });
      expect((await postFee(f)).amountVnd).toBe('20000');
    });
    it('refuses an unbound/wrong-tenant worker and forged financial or source payloads', async () => {
      const f = await fixture();
      const confirmation = await cartons.confirm(f.asnId, f.input(), context());
      const source = await sourceFor(f);
      expect(await producer.produce(source.id, randomUUID())).toBe(false);
      await expect(
        worker.withSystemJobContext(
          'receipt_billing',
          'outbox.update',
          (tx) =>
            tx.outboxEvent.update({
              where: { id: source.id },
              data: { status: 'PUBLISHED' },
            }),
          { jobId: source.id, tenantId: f.tenantId },
        ),
      ).rejects.toBeDefined();
      expect(
        (
          await owner.outboxEvent.findUniqueOrThrow({
            where: { id: source.id },
          })
        ).status,
      ).toBe('PENDING');
      const forged = () =>
        worker.withSystemJobContext(
          'receipt_billing',
          'outbox.update',
          (tx) =>
            tx.outboxEvent.create({
              data: {
                ownerScope: 'TENANT',
                tenantId: f.tenantId,
                warehouseId,
                aggregateType: 'service_usage',
                aggregateId: confirmation.id,
                type: 'billing.service_requested',
                payload: {
                  tenantId: f.tenantId,
                  qty: '9999',
                  type: 'INBOUND_CARTON',
                  refType: 'RECEIPT_CARTONS',
                  refId: confirmation.id,
                },
              },
            }),
          { jobId: source.id, tenantId: f.tenantId },
        );
      await expect(forged()).rejects.toBeDefined();
      await producer.produce(source.id, f.tenantId);
      const intent = await owner.outboxEvent.findFirstOrThrow({
        where: { tenantId: f.tenantId, type: 'billing.service_requested' },
      });
      expect(
        await worker.withSystemJobContext(
          'receipt_billing',
          'outbox.update',
          (tx) =>
            tx.outboxEvent.updateMany({
              where: { id: intent.id },
              data: { status: 'PUBLISHED' },
            }),
          { jobId: source.id, tenantId: f.tenantId },
        ),
      ).toEqual({ count: 0 });
      expect(
        (
          await owner.outboxEvent.findUniqueOrThrow({
            where: { id: intent.id },
          })
        ).status,
      ).toBe('PENDING');
      await expect(
        app.withOrcaContext(context(), (tx) =>
          tx.receiptCartonConfirmation.update({
            where: { id: confirmation.id },
            data: { actualCartonCount: 9999 },
          }),
        ),
      ).rejects.toBeDefined();
      await expect(
        worker.withSystemJobContext(
          'receipt_billing',
          'inventory.update',
          (tx) => tx.inventoryStock.findMany(),
          { jobId: source.id, tenantId: f.tenantId },
        ),
      ).resolves.toEqual([]);
      await expect(
        worker.withSystemJobContext('receipt_billing', 'outbox.read', (tx) =>
          tx.receiptCartonConfirmation.findMany(),
        ),
      ).resolves.toEqual([]);
    });
  },
);
