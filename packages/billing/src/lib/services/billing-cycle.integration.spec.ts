import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';

import { BillingClock } from './billing-clock';
import { DailyStorageService } from './daily-storage.service';
import { MonthlyInvoiceService } from './monthly-invoice.service';
import { InvoiceQueryService } from './invoice-query.service';
import { BillingFacade } from './billing-facade.service';
import { PlanChangeWorkerService } from './plan-change-worker.service';
import { CommercialLifecycleService } from './commercial-lifecycle.service';

const enabled = Boolean(process.env['BILLING_TEST_WORKER_URL']);
function url(name: string): string {
  const value = process.env[name];
  if (
    process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
    !value ||
    !new URL(value).pathname.endsWith('_test') ||
    !['localhost', '127.0.0.1'].includes(new URL(value).hostname)
  )
    throw new Error(
      'Billing cycles require an explicit disposable loopback *_test database.',
    );
  return value;
}
const adminId = '00000300-0000-0000-0000-000000000001';
const accountant: AuthPrincipal = {
  actorScope: 'PLATFORM',
  tenantId: null,
  userId: '00000300-0000-0000-0000-000000000005',
  email: 'accountant@example.test',
  roles: ['ORCA_ACCOUNTANT'],
  permissions: [],
  sessionId: randomUUID(),
  fullName: 'Synthetic Accountant',
  phone: null,
  avatarUrl: null,
};

(enabled ? describe : describe.skip)(
  'SS-1022 cycles with actual PostgreSQL RLS',
  () => {
    let owner: PrismaClient, worker: PrismaService, app: PrismaService;
    beforeAll(() => {
      owner = new PrismaClient({
        datasources: { db: { url: url('BILLING_TEST_OWNER_URL') } },
      });
      worker = new PrismaService({
        datasources: { db: { url: url('BILLING_TEST_WORKER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: url('BILLING_TEST_APP_URL') } },
      });
    });
    afterAll(async () => {
      await Promise.all([
        owner?.$disconnect(),
        worker?.$disconnect(),
        app?.$disconnect(),
      ]);
    });

    async function fixture(tiered = false, monthlyFeeVnd = '7000000') {
      const tenantId = randomUUID(),
        userId = randomUUID();
      await owner.tenant.create({
        data: { id: tenantId, name: 'Synthetic SS1022 seller', slug: tenantId },
      });
      await owner.user.create({
        data: {
          id: userId,
          tenantId,
          email: `${userId}@example.test`,
          passwordHash: 'synthetic-no-login',
          fullName: 'Synthetic Owner',
          emailVerifiedAt: new Date('2026-09-01'),
        },
      });
      const role = await owner.role.findUniqueOrThrow({
        where: { code: 'SELLER_OWNER' },
      });
      await owner.userRole.create({
        data: { tenantId, userId, roleId: role.id },
      });
      const parent = await owner.subscriptionPlan.create({
        data: {
          code: tenantId,
          name: 'Synthetic plan',
          orderQuota: 0,
          apiCallQuota: 0,
        },
      });
      const plan = await owner.servicePlanVersion.create({
        data: {
          planId: parent.id,
          versionNo: 1,
          monthlyFeeVnd,
          salesOrderAllowance: 0,
          storageAllowanceM3: '1',
          warehouseAllowance: 3,
          includedServices: { inboundCartonAllowance: '0' },
          effectiveFrom: new Date('2026-01-01'),
          publishedByPlatformUserId: adminId,
        },
      });
      const tariff = await owner.serviceTariffVersion.create({
        data: {
          code: tenantId,
          versionNo: 1,
          effectiveFrom: new Date('2026-01-01'),
          status: 'DRAFT',
          publishedByPlatformUserId: adminId,
        },
      });
      await owner.serviceTariffLine.create({
        data: {
          tariffVersionId: tariff.id,
          feeType: 'STORAGE_M3_DAY',
          unit: 'M3_DAY',
          lowerBound: '0',
          upperBound: tiered ? '1' : null,
          unitPriceVnd: '1000',
          roundingPolicy: { version: 1, rounding: 'CEIL_VND' },
        },
      });
      if (tiered) {
        await owner.serviceTariffLine.create({
          data: {
            tariffVersionId: tariff.id,
            feeType: 'STORAGE_M3_DAY',
            unit: 'M3_DAY',
            lowerBound: '1',
            unitPriceVnd: '800',
            roundingPolicy: { version: 1, rounding: 'CEIL_VND' },
          },
        });
      }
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
          agreementVersionRef: 'SS1022-TEST-ONLY',
          planVersionId: plan.id,
          serviceTariffVersionId: tariff.id,
          freightTariffVersionId: freight.id,
          status: 'CONFIRMED',
          confirmedByPlatformUserId: adminId,
          confirmedAt: new Date('2026-09-01'),
          signedEvidenceKey: 'synthetic-no-real-signature',
          effectiveFrom: new Date('2026-09-01'),
          depositRequiredVnd: '0',
          creditLimitVnd: '5000000',
          claimCapVnd: '1000000',
        },
      });
      const obligation = await owner.paymentObligation.create({
        data: {
          tenantId,
          contractId: contract.id,
          purpose: 'PLAN_FEE',
          periodKey: 'INITIAL',
          amountDueVnd: '7000000',
          dueOn: new Date('2026-09-08'),
          status: 'SATISFIED',
          sourceReference: `synthetic-initial:${tenantId}`,
        },
      });
      const payment = await owner.paymentTransaction.create({
        data: {
          tenantId,
          provider: 'SYNTHETIC',
          environment: 'SANDBOX',
          merchantRef: 'SS1022-TEST',
          internalReference: randomUUID(),
          amountVnd: '7000000',
          currency: 'VND',
          status: 'VERIFIED',
          verifiedAt: new Date('2026-09-01'),
          verifiedByPlatformUserId: accountant.userId,
          bankReference: randomUUID(),
          evidenceKey: 'synthetic-initial-payment',
        },
      });
      await owner.paymentAllocation.create({
        data: {
          tenantId,
          paymentTransactionId: payment.id,
          paymentObligationId: obligation.id,
          amountVnd: '7000000',
          allocationReference: randomUUID(),
        },
      });
      await owner.tenant.update({
        where: { id: tenantId },
        data: {
          currentContractId: contract.id,
          serviceStatus: 'ACTIVE',
          serviceActivatedAt: new Date('2026-09-01'),
        },
      });
      const product = await owner.product.create({
        data: {
          tenantId,
          sku: 'SS1022',
          name: 'Synthetic physical stock',
          weightG: 100,
          lengthCm: 10,
          widthCm: 10,
          heightCm: 10,
          declaredValue: 0,
          trackLot: true,
          trackExpiry: true,
        },
      });
      const lot = await owner.productLot.create({
        data: {
          tenantId,
          productId: product.id,
          lotCode: 'TEST-LOT',
          expiresOn: new Date('2027-12-31'),
          firstReceivedAt: new Date('2026-09-01'),
          status: 'SELLABLE',
        },
      });
      for (const [index, qty] of (tiered ? [150, 150] : [80, 60]).entries()) {
        const warehouse = await owner.warehouse.create({
          data: {
            code: randomUUID(),
            name: 'Synthetic SS1022 warehouse',
            address: 'Synthetic',
            provinceCode: '01',
            wardCode: 'TEST',
            latitude: 0,
            longitude: 0,
            dailyCapacity: 1000,
            ownershipScope: 'PLATFORM',
            status: 'ACTIVE',
          },
        });
        const zone = await owner.warehouseZone.create({
          data: {
            warehouseId: warehouse.id,
            code: 'STORAGE',
            zoneType: 'STORAGE',
            isActive: true,
          },
        });
        const bin = await owner.binLocation.create({
          data: {
            warehouseId: warehouse.id,
            zoneId: zone.id,
            code: 'TEST-BIN',
            barcode: randomUUID(),
            maxWeightG: 1000000,
            maxVolumeM3: '100',
            isActive: true,
          },
        });
        await owner.inventoryStock.create({
          data: {
            tenantId,
            warehouseId: warehouse.id,
            productId: product.id,
            lotId: lot.id,
            binId: bin.id,
            positionKind: 'LOT_BIN',
            stockState: index ? 'QUARANTINE' : 'SELLABLE',
            unitWeightG: 100,
            unitVolumeM3: '0.01',
            onHandQty: qty,
            reservedQty: index ? 0 : 10,
          },
        });
      }
      let instant = new Date('2026-10-01T00:00:00+07:00');
      const clock: BillingClock = { now: () => instant };
      const storage = new DailyStorageService(worker, clock),
        monthly = new MonthlyInvoiceService(worker, clock),
        queries = new InvoiceQueryService(app, clock);
      const seller: AuthPrincipal = {
        actorScope: 'TENANT',
        tenantId,
        userId,
        email: `${userId}@example.test`,
        roles: ['SELLER_OWNER'],
        permissions: [],
        sessionId: randomUUID(),
        fullName: 'Synthetic Owner',
        phone: null,
        avatarUrl: null,
      };
      const price = async () => {
        const intents = await owner.outboxEvent.findMany({
          where: { tenantId, type: 'billing.service_requested' },
          orderBy: { id: 'asc' },
        });
        const facade = new BillingFacade(worker);
        for (const source of intents) {
          const payload = source.payload;
          if (
            !payload ||
            typeof payload !== 'object' ||
            Array.isArray(payload) ||
            typeof payload['refId'] !== 'string' ||
            typeof payload['qty'] !== 'string'
          )
            throw new Error('Fixture intent missing');
          await facade.record(
            {
              tenantId,
              type: 'STORAGE_M3_DAY',
              refType: 'DAILY_STORAGE_RUN',
              refId: payload['refId'],
              qty: payload['qty'],
            },
            { sourceEventId: source.id },
          );
        }
      };
      return {
        tenantId,
        contract,
        plan,
        parent,
        product,
        seller,
        storage,
        monthly,
        close: (month: string) =>
          new MonthlyInvoiceService(app, clock).close(
            tenantId,
            month,
            accountant,
          ),
        queries,
        clock,
        price,
        setTime: (value: string) => {
          instant = new Date(value);
        },
      };
    }

    it('requests, rejects, resubmits and applies a plan through real Owner/Admin/worker RLS', async () => {
      const f = await fixture();
      f.setTime('2026-09-20T08:00:00Z');
      const parent = await owner.subscriptionPlan.upsert({
        where: { code: 'BASIC' },
        update: {},
        create: {
          code: 'BASIC',
          name: 'Synthetic Basic',
          orderQuota: 0,
          apiCallQuota: 0,
        },
      });
      const latest = await owner.servicePlanVersion.findFirst({
        where: { planId: parent.id },
        orderBy: { versionNo: 'desc' },
      });
      const target = await owner.servicePlanVersion.create({
        data: {
          planId: parent.id,
          versionNo: (latest?.versionNo ?? 0) + 1,
          monthlyFeeVnd: '8000000',
          salesOrderAllowance: 500,
          warehouseAllowance: 3,
          storageAllowanceM3: '2',
          includedServices: {},
          effectiveFrom: new Date('2026-01-01'),
          publishedByPlatformUserId: adminId,
        },
      });
      const lifecycle = new CommercialLifecycleService(app, f.clock);
      const admin = {
        ...accountant,
        userId: adminId,
        roles: ['ORCA_ADMIN'] as AuthPrincipal['roles'],
      };
      const payload = {
        planVersionId: target.id,
        operationKey: randomUUID(),
        expectedVersion: f.contract.version,
      };
      const first = await lifecycle.requestPlanChange(f.seller, payload);
      expect(await lifecycle.requestPlanChange(f.seller, payload)).toEqual(
        first,
      );
      await expect(
        lifecycle.requestPlanChange(f.seller, {
          ...payload,
          operationKey: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.PLAN_CHANGE_PENDING' });
      await expect(
        lifecycle.rejectPlanChange(f.seller, f.tenantId, first.id, {
          expectedVersion: f.contract.version,
          reason: 'Not authorized',
        }),
      ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
      await lifecycle.rejectPlanChange(admin, f.tenantId, first.id, {
        expectedVersion: f.contract.version,
        reason: 'Review before resubmitting',
      });
      const next = await lifecycle.requestPlanChange(f.seller, {
        ...payload,
        operationKey: randomUUID(),
      });
      await lifecycle.schedulePlanChange(admin, f.tenantId, next.id);
      const event = await owner.outboxEvent.findFirstOrThrow({
        where: { tenantId: f.tenantId, type: 'commercial.plan_change_due' },
      });
      expect(event.availableAt.toISOString()).toBe('2026-09-30T17:00:00.000Z');
      const processor = new PlanChangeWorkerService(worker, f.clock);
      expect(await processor.applyDue(f.tenantId, f.contract.id)).toBe(
        'WAITING',
      );
      f.setTime('2026-09-30T17:00:00Z');
      expect(await processor.applyDue(f.tenantId, f.contract.id)).toBe(
        'COMPLETED',
      );
      expect(await processor.applyDue(f.tenantId, f.contract.id)).toBe(
        'COMPLETED',
      );
      expect(
        (
          await owner.sellerContract.findUniqueOrThrow({
            where: { id: f.contract.id },
          })
        ).planVersionId,
      ).toBe(f.plan.id);
      expect(
        await owner.sellerPlanChange.findUniqueOrThrow({
          where: { id: next.id },
        }),
      ).toMatchObject({ status: 'APPLIED', planVersionId: target.id });
    });

    it('captures reserved and quarantine volume once across warehouses and prices only excess', async () => {
      const f = await fixture();
      const runs = await Promise.all([
        f.storage.capture(f.tenantId),
        f.storage.capture(f.tenantId),
      ]);
      expect(new Set(runs.map((r) => r?.id)).size).toBe(1);
      expect(runs.filter((r) => r?.isReplay)).toHaveLength(1);
      const snapshots = await owner.inventoryDailySnapshot.findMany({
        where: { tenantId: f.tenantId },
      });
      expect(snapshots.reduce((sum, s) => sum + s.accountableQty, 0)).toBe(140);
      expect(
        snapshots
          .reduce(
            (sum, s) => sum.plus(s.accountableVolumeM3),
            new Prisma.Decimal(0),
          )
          .toString(),
      ).toBe('1.4');
      await f.price();
      await f.price();
      const events = await owner.billableEvent.findMany({
        where: { tenantId: f.tenantId },
      });
      expect(
        events
          .reduce((sum, e) => sum.plus(e.amountVnd), new Prisma.Decimal(0))
          .toString(),
      ).toBe('400');
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId, sourceType: 'BILLABLE_EVENT' },
        }),
      ).toBe(1);
      await expect(
        owner.billingDailyRun.updateMany({
          where: { tenantId: f.tenantId },
          data: { cutoffAt: new Date() },
        }),
      ).rejects.toThrow();
    });

    it('prices the seller daily total as one tariff band regardless of warehouse split', async () => {
      const f = await fixture(true);
      const run = await f.storage.capture(f.tenantId);
      const sources = await owner.outboxEvent.findMany({
        where: { tenantId: f.tenantId, type: 'billing.service_requested' },
      });
      expect(sources).toHaveLength(1);
      expect(sources[0]?.payload).toMatchObject({
        qty: '3',
        refId: run?.id,
        refType: 'DAILY_STORAGE_RUN',
      });
      await f.price();
      const entries = await owner.sellerLedgerEntry.findMany({
        where: { tenantId: f.tenantId, sourceType: 'BILLABLE_EVENT' },
      });
      expect(entries).toHaveLength(1);
      // 3 m³ - 1 m³ allowance = 2 m³, priced at the agreed 800 VND band.
      expect(entries[0]?.signedAmountVnd.toString()).toBe('-1600');
    });

    it('persists an empty cutoff and does not bill later stock as if it existed at that cutoff', async () => {
      const f = await fixture();
      await owner.inventoryStock.updateMany({
        where: { tenantId: f.tenantId },
        data: { reservedQty: 0, onHandQty: 0 },
      });
      const run = await f.storage.capture(f.tenantId);
      expect(run?.snapshotCount).toBe(0);
      await owner.inventoryStock.updateMany({
        where: { tenantId: f.tenantId },
        data: { onHandQty: 200 },
      });
      expect(await f.storage.capture(f.tenantId)).toEqual({
        ...run,
        isReplay: true,
      });
      expect(
        await owner.outboxEvent.count({
          where: { tenantId: f.tenantId, type: 'billing.service_requested' },
        }),
      ).toBe(0);
    });

    it('continues charging physical storage for a suspended seller', async () => {
      const f = await fixture();
      await owner.tenant.update({
        where: { id: f.tenantId },
        data: { serviceStatus: 'SUSPENDED' },
      });
      expect((await f.storage.capture(f.tenantId))?.snapshotCount).toBe(2);
      await f.price();
      expect(
        await owner.billableEvent.count({ where: { tenantId: f.tenantId } }),
      ).toBe(2);
    });

    it('rejects unmapped positive stock and rolls back the entire capture', async () => {
      const f = await fixture();
      const stock = await owner.inventoryStock.findFirstOrThrow({
        where: { tenantId: f.tenantId },
      });
      await owner.inventoryStock.create({
        data: {
          tenantId: f.tenantId,
          warehouseId: stock.warehouseId,
          productId: f.product.id,
          onHandQty: 1,
          reservedQty: 0,
          positionKind: 'LEGACY_UNMAPPED',
        },
      });
      await expect(f.storage.capture(f.tenantId)).rejects.toThrow();
      expect(
        await owner.billingDailyRun.count({ where: { tenantId: f.tenantId } }),
      ).toBe(0);
      expect(
        await owner.inventoryDailySnapshot.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(0);
      expect(
        await owner.outboxEvent.count({
          where: { tenantId: f.tenantId, type: 'billing.service_requested' },
        }),
      ).toBe(0);
    });

    it('issues one subscription and one debit under concurrent retries with a seven-day due date', async () => {
      const f = await fixture();
      f.setTime('2026-10-31T17:00:00Z');
      const ids = await Promise.all([
        f.monthly.subscribe(f.tenantId),
        f.monthly.subscribe(f.tenantId),
      ]);
      expect(ids[0]).toBe(ids[1]);
      expect(ids[0]).not.toBeNull();
      const invoice = await owner.invoice.findUniqueOrThrow({
        where: { id: ids[0] ?? '' },
      });
      expect(invoice).toMatchObject({
        documentType: 'PLAN',
        status: 'ISSUED',
        periodKey: '2026-11',
        dueOn: new Date('2026-11-08'),
      });
      const entries = await owner.sellerLedgerEntry.findMany({
        where: { tenantId: f.tenantId, sourceType: 'SUBSCRIPTION' },
      });
      expect(entries).toHaveLength(1);
      expect(entries[0]?.signedAmountVnd.toString()).toBe('-7000000');
      const view = await f.queries.detail(f.seller, invoice.id);
      expect(view).toMatchObject({
        invoiceKind: 'SUBSCRIPTION',
        outstandingVnd: '7000000',
        paymentRequired: true,
        paymentStatus: 'UNPAID',
      });
      const before = await owner.paymentTransaction.count({
        where: { tenantId: f.tenantId },
      });
      expect(
        await f.queries.paymentInstructions(f.seller, invoice.id),
      ).toMatchObject({
        amountVnd: '7000000',
        method: 'VERIFIED_BANK_TRANSFER',
        verificationRequired: true,
      });
      expect(
        await owner.paymentTransaction.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(before);
      f.setTime('2026-11-08T16:59:59Z');
      expect((await f.queries.detail(f.seller, invoice.id)).paymentStatus).toBe(
        'UNPAID',
      );
      f.setTime('2026-11-08T17:00:00Z');
      expect((await f.queries.detail(f.seller, invoice.id)).paymentStatus).toBe(
        'EXPIRED',
      );
    });

    it('does not charge the activation month twice', async () => {
      const f = await fixture();
      f.setTime('2026-09-01T00:00:00+07:00');
      expect(await f.monthly.subscribe(f.tenantId)).toBeNull();
      expect(
        await owner.invoice.count({
          where: { tenantId: f.tenantId, documentType: 'PLAN' },
        }),
      ).toBe(0);
    });

    it('waits for a due plan application and uses the new fee and allowance without repricing historical sources', async () => {
      const f = await fixture();
      f.setTime('2026-09-30T00:00:00+07:00');
      await f.storage.capture(f.tenantId);
      f.setTime('2026-10-01T00:00:00+07:00');
      await f.storage.capture(f.tenantId);
      const plan = await owner.servicePlanVersion.create({
        data: {
          planId: f.parent.id,
          versionNo: 2,
          monthlyFeeVnd: '9000000',
          salesOrderAllowance: 0,
          storageAllowanceM3: '2',
          warehouseAllowance: 3,
          includedServices: { inboundCartonAllowance: '0' },
          effectiveFrom: new Date('2026-09-01'),
          publishedByPlatformUserId: adminId,
        },
      });
      // Historical test setup uses the real Owner/Admin/worker policies and
      // transitions; no trigger or RLS bypass is used for plan changes.
      const change = await app.withOrcaActor(
        orcaDatabaseContext(f.seller, 'contract.create'),
        (tx) =>
          tx.sellerPlanChange.create({
            data: {
              tenantId: f.tenantId,
              contractId: f.contract.id,
              requestedByUserId: f.seller.userId,
              planVersionId: plan.id,
              effectiveOn: new Date('2026-10-01'),
              operationKey: randomUUID(),
              status: 'REQUESTED',
            },
          }),
      );
      await app.withOrcaActor(
        orcaDatabaseContext(
          { ...accountant, userId: adminId, roles: ['ORCA_ADMIN'] },
          'contract.update',
          { tenantId: f.tenantId },
        ),
        (tx) =>
          tx.sellerPlanChange.update({
            where: { id: change.id },
            data: { status: 'SCHEDULED' },
          }),
      );
      await expect(f.monthly.subscribe(f.tenantId)).rejects.toMatchObject({
        code: 'COMMERCIAL.BILLING_PLAN_CHANGE_PENDING',
        retryable: true,
      });
      await expect(f.price()).rejects.toMatchObject({
        code: 'COMMERCIAL.BILLING_PLAN_CHANGE_PENDING',
        retryable: true,
      });
      expect(
        await owner.invoice.count({ where: { tenantId: f.tenantId } }),
      ).toBe(0);
      expect(
        await new PlanChangeWorkerService(worker, {
          now: () => new Date('2026-09-30T17:00:00Z'),
        }).applyDue(f.tenantId, f.contract.id),
      ).toBe('COMPLETED');
      await f.price();
      const charges = await owner.billableEvent.findMany({
        where: { tenantId: f.tenantId },
      });
      const totalAt = (month: string) =>
        charges
          .filter((e) => e.eventAt.toISOString().startsWith(month))
          .reduce((sum, e) => sum.plus(e.amountVnd), new Prisma.Decimal(0))
          .toString();
      expect(totalAt('2026-09')).toBe('400');
      // The October 1 VN cutoff is September 30 UTC.
      const october = charges.filter(
        (e) => e.eventAt.toISOString() === '2026-09-30T17:00:00.000Z',
      );
      expect(
        october
          .reduce((sum, e) => sum.plus(e.amountVnd), new Prisma.Decimal(0))
          .toString(),
      ).toBe('0');
      const id = await f.monthly.subscribe(f.tenantId);
      expect((await f.queries.detail(f.seller, id ?? '')).totalVnd).toBe(
        '9000000',
      );
    });

    it('rejects an absent closing actor without freezing a period', async () => {
      const f = await fixture();
      f.setTime('2026-11-01T00:00:00+07:00');
      await expect(
        // @ts-expect-error Exercise an untrusted JavaScript caller omitting the required actor.
        f.monthly.close(f.tenantId, '2026-10'),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.BILLING_ACCOUNTANT_REQUIRED',
      });
      expect(
        await owner.billingPeriodClosure.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(0);
      expect(await f.close('2026-10')).toEqual({ invoiceIds: [] });
    });

    it('issues a zero-fee subscription without a debit or a collectible obligation', async () => {
      const f = await fixture(false, '0');
      f.setTime('2026-11-01T00:00:00+07:00');
      const id = (await f.monthly.subscribe(f.tenantId)) ?? '';
      expect(await f.queries.detail(f.seller, id)).toMatchObject({
        totalVnd: '0',
        outstandingVnd: '0',
        paymentStatus: 'PAID',
        paymentRequired: false,
      });
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId, sourceType: 'SUBSCRIPTION' },
        }),
      ).toBe(0);
      expect(
        await owner.paymentObligation.count({ where: { invoiceId: id } }),
      ).toBe(0);
      await expect(
        f.queries.paymentInstructions(f.seller, id),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.INVOICE_NOT_PAYABLE',
      });
    });

    it('does not label a nonzero invoice paid after its collectible obligation is cancelled', async () => {
      const f = await fixture();
      const id = (await f.monthly.subscribe(f.tenantId)) ?? '';
      await owner.paymentObligation.updateMany({
        where: { tenantId: f.tenantId, invoiceId: id },
        data: { status: 'CANCELLED' },
      });
      expect(await f.queries.detail(f.seller, id)).toMatchObject({
        totalVnd: '7000000',
        paidVnd: '0',
        outstandingVnd: '0',
        paymentStatus: 'UNPAID',
        paymentRequired: false,
      });
      await expect(
        f.queries.paymentInstructions(f.seller, id),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.INVOICE_NOT_PAYABLE' });
    });

    it('waits for pricing, traces each monthly fee and does not debit storage again', async () => {
      const f = await fixture();
      await f.storage.capture(f.tenantId);
      f.setTime('2026-11-01T00:00:00+07:00');
      await expect(f.close('2026-10')).rejects.toMatchObject({
        code: 'COMMERCIAL.BILLING_SOURCES_PENDING',
      });
      await f.price();
      const before = await owner.sellerLedgerEntry.count({
        where: { tenantId: f.tenantId },
      });
      const results = await Promise.all([
        f.close('2026-10'),
        f.close('2026-10'),
      ]);
      expect(results[0]).toEqual(results[1]);
      expect(results[0]?.invoiceIds).toHaveLength(1);
      const id = results[0]?.invoiceIds[0] ?? '';
      const lines = await f.queries.lines(f.seller, id, { limit: 1 });
      expect(lines.items).toHaveLength(1);
      expect(lines.pagination.hasNext).toBe(true);
      expect(
        lines.items.every(
          (line) =>
            line.billableEventId &&
            line.refType === 'DAILY_STORAGE_RUN' &&
            line.tariffVersionRef,
        ),
      ).toBe(true);
      const bytes = await f.queries.pdf(f.seller, id);
      expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
      expect(bytes.toString()).toContain('400 VND');
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(before);
      await expect(
        owner.invoiceLine.updateMany({
          where: { invoiceId: id },
          data: { amountVnd: '1' },
        }),
      ).rejects.toThrow();
    });

    it('allows the live Accountant to close a period through the app role with the same source barrier', async () => {
      const f = await fixture();
      await f.storage.capture(f.tenantId);
      f.setTime('2026-11-01T00:00:00+07:00');
      const service = new MonthlyInvoiceService(app, f.clock);
      await expect(
        service.close(f.tenantId, '2026-10', accountant),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.BILLING_SOURCES_PENDING',
      });
      await f.price();
      const closed = await service.close(f.tenantId, '2026-10', accountant);
      expect(closed.invoiceIds).toHaveLength(1);
      await expect(
        service.close(f.tenantId, '2026-10', {
          ...accountant,
          userId: adminId,
          roles: ['ORCA_ADMIN'],
        }),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.BILLING_ACCOUNTANT_REQUIRED',
      });
    });

    it('rejects header and line mutations of an issued invoice under the real Accountant role', async () => {
      const f = await fixture();
      f.setTime('2026-11-01T00:00:00+07:00');
      const id = (await f.monthly.subscribe(f.tenantId)) ?? '';
      const before = await owner.invoice.findUniqueOrThrow({
        where: { id },
        include: { orcaInvoiceLineInvoiceId: true },
      });
      const line = before.orcaInvoiceLineInvoiceId[0];
      if (!line) throw new Error('Expected issued subscription line');
      const operations: ((tx: Prisma.TransactionClient) => Promise<unknown>)[] =
        [
          (tx: Prisma.TransactionClient) =>
            tx.invoice.update({ where: { id }, data: { status: 'DRAFT' } }),
          (tx: Prisma.TransactionClient) =>
            tx.invoice.delete({ where: { id } }),
          (tx: Prisma.TransactionClient) =>
            tx.invoiceLine.update({
              where: { id: line.id },
              data: { amountVnd: '1' },
            }),
          (tx: Prisma.TransactionClient) =>
            tx.invoiceLine.delete({ where: { id: line.id } }),
          (tx: Prisma.TransactionClient) =>
            tx.invoiceLine.create({
              data: {
                tenantId: f.tenantId,
                invoiceId: id,
                lineNo: 9999,
                descriptionSnapshot: 'Forbidden post-issue insertion',
                quantity: '1',
                unit: 'TEST',
                unitPriceVnd: '1',
                amountVnd: '1',
              },
            }),
        ];
      for (const operation of operations) {
        await expect(
          app.withOrcaActor(
            orcaDatabaseContext(accountant, 'finance.create', {
              tenantId: f.tenantId,
            }),
            operation,
          ),
        ).rejects.toThrow();
      }
      expect(
        await owner.invoice.findUniqueOrThrow({
          where: { id },
          include: { orcaInvoiceLineInvoiceId: true },
        }),
      ).toEqual(before);
    });
    it('carries a late explicit adjustment forward without rewriting an issued statement', async () => {
      const f = await fixture();
      await f.storage.capture(f.tenantId);
      await f.price();
      f.setTime('2026-11-01T00:00:00+07:00');
      const closed = await f.close('2026-10');
      const correction = await owner.sellerLedgerEntry.create({
        data: {
          tenantId: f.tenantId,
          accountKind: 'OPERATING',
          entryType: 'ADJUST',
          signedAmountVnd: '100',
          sourceType: 'APPROVED_FEE_CORRECTION',
          sourceId: randomUUID(),
          componentKey: 'correction',
          effectiveAt: new Date('2026-10-15'),
          postedAt: new Date('2026-11-02'),
          evidenceRef: 'synthetic-approved-adjustment',
        },
      });
      expect(await f.close('2026-10')).toEqual(closed);
      f.setTime('2026-12-01T00:00:00+07:00');
      const next = await f.close('2026-11');
      const lines = await owner.invoiceLine.findMany({
        where: { invoiceId: next.invoiceIds[0] },
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]?.ledgerEntryId).toBe(correction.id);
      expect(lines[0]?.amountVnd.toString()).toBe('-100');
    });

    it('enforces seller isolation, scoped platform reads and role revocation', async () => {
      const f = await fixture(),
        other = await fixture();
      f.setTime('2026-11-01T00:00:00+07:00');
      const id = (await f.monthly.subscribe(f.tenantId)) ?? '';
      await expect(
        other.queries.detail(other.seller, id),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.INVOICE_NOT_FOUND' });
      expect((await f.queries.detail(accountant, id, f.tenantId)).id).toBe(id);
      const platformRoles: AuthPrincipal['roles'] = [
        'ORCA_ADMIN',
        'OPS_DISPATCHER',
        'WAREHOUSE_MANAGER',
        'WAREHOUSE_STAFF',
        'ORCA_ACCOUNTANT',
      ];
      for (const [index, role] of platformRoles.entries()) {
        const actor: AuthPrincipal = {
          ...accountant,
          userId: `00000300-0000-0000-0000-00000000000${index + 1}`,
          roles: [role],
        };
        if (role === 'ORCA_ADMIN' || role === 'ORCA_ACCOUNTANT')
          expect((await f.queries.detail(actor, id, f.tenantId)).id).toBe(id);
        else
          await expect(
            f.queries.detail(actor, id, f.tenantId),
          ).rejects.toMatchObject({ code: 'COMMERCIAL.INVOICE_SCOPE_DENIED' });
      }
      await expect(
        f.queries.detail({ ...f.seller, roles: ['SELLER_STAFF'] }, id),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.INVOICE_SCOPE_DENIED' });
      await owner.userRole.deleteMany({
        where: { tenantId: f.tenantId, userId: f.seller.userId },
      });
      await expect(f.queries.pdf(f.seller, id)).rejects.toMatchObject({
        code: 'COMMERCIAL.INVOICE_NOT_FOUND',
      });
    });

    it('paginates invoices chronologically even when UUID order is reversed', async () => {
      const f = await fixture();
      const suffix = randomUUID().slice(8);
      const older = 'ffffffff' + suffix,
        newer = '00000000' + suffix;
      for (const [id, month, at] of [
        [older, '2026-09', '2026-09-01'],
        [newer, '2026-10', '2026-10-01'],
      ]) {
        if (!id || !month || !at)
          throw new Error('Missing chronological fixture');
        await owner.invoice.create({
          data: {
            id,
            tenantId: f.tenantId,
            contractId: f.contract.id,
            invoiceNo: id,
            documentType: 'PLAN',
            status: 'DRAFT',
            periodKey: month,
            totalVnd: '0',
            dueOn: new Date(at),
            createdAt: new Date(at),
          },
        });
      }
      const first = await f.queries.list(f.seller, { limit: 1 });
      expect(first.items.map((item) => item.id)).toEqual([newer]);
      expect(first.pagination.hasNext).toBe(true);
      const second = await f.queries.list(f.seller, {
        limit: 1,
        cursor: first.pagination.nextCursor ?? undefined,
      });
      expect(second.items.map((item) => item.id)).toEqual([older]);
      expect(second.pagination.hasNext).toBe(false);
    });

    it('denies app-role worker impersonation and ordinary app reads without context', async () => {
      const f = await fixture();
      await expect(
        new DailyStorageService(app, f.clock).capture(f.tenantId),
      ).rejects.toThrow();
      expect(
        await app.invoice.findMany({ where: { tenantId: f.tenantId } }),
      ).toEqual([]);
      const roles = await worker.$queryRaw<
        { rolsuper: boolean; rolbypassrls: boolean }[]
      >`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
      expect(roles).toEqual([{ rolsuper: false, rolbypassrls: false }]);
    });
  },
);
