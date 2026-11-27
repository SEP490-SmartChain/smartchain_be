import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import {
  PrismaClient,
  type Prisma,
  type ServicePlanVersion,
} from '@prisma/client';

import { PrismaService } from '@orca/db';
import type { AuthPrincipal, PlatformStaffService } from '@orca/iam';
import type { RecordServiceFee } from '@orca/shared';
import type { PrivateArtifactStorage } from '@orca/uploads';

import { BillingFacade } from './billing-facade.service';
import { ServiceTariffService } from './service-tariff.service';
import { ServiceBillingOutboxService } from './service-billing-outbox.service';
import { canonicalJson, sha256 } from '../domain/commercial.rules';
import type { SignNowPort } from '../ports/signnow.port';
import { PlanCatalogService } from './plan-catalog.service';
import { SellerContractService } from './seller-contract.service';

const enabled = Boolean(process.env['BILLING_TEST_WORKER_URL']);
function testUrl(name: string): string {
  const value = process.env[name];
  if (
    process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
    !value ||
    !new URL(value).pathname.endsWith('_test') ||
    !['127.0.0.1', 'localhost'].includes(new URL(value).hostname)
  )
    throw new Error(
      'SS-999 integration requires an explicit loopback disposable *_test database.',
    );
  return value;
}
const adminId = '00000300-0000-0000-0000-000000000001';
const accountantId = '00000300-0000-0000-0000-000000000005';
const at = '2026-10-17T00:00:00.000Z';

(enabled ? describe : describe.skip)(
  'SS-999 durable billing with restricted PostgreSQL roles',
  () => {
    let owner: PrismaClient,
      worker: PrismaService,
      app: PrismaService,
      billing: BillingFacade;
    beforeAll(() => {
      owner = new PrismaClient({
        datasources: { db: { url: testUrl('BILLING_TEST_OWNER_URL') } },
      });
      worker = new PrismaService({
        datasources: { db: { url: testUrl('BILLING_TEST_WORKER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: testUrl('BILLING_TEST_APP_URL') } },
      });
      billing = new BillingFacade(worker);
    });
    afterAll(async () => {
      await Promise.all([
        owner?.$disconnect(),
        worker?.$disconnect(),
        app?.$disconnect(),
      ]);
    });

    async function fixturePlan(
      code: string,
      allowance: number,
      includedServices: Prisma.InputJsonValue = { inboundCartonAllowance: '0' },
    ) {
      const parent = await owner.subscriptionPlan.create({
        data: {
          code,
          name: 'Synthetic billing plan',
          orderQuota: allowance,
          apiCallQuota: 0,
        },
      });
      return owner.servicePlanVersion.create({
        data: {
          planId: parent.id,
          versionNo: 1,
          monthlyFeeVnd: '7000000',
          salesOrderAllowance: allowance,
          storageAllowanceM3: '1',
          warehouseAllowance: 1,
          includedServices,
          effectiveFrom: new Date('2026-01-01'),
          publishedByPlatformUserId: adminId,
        },
      });
    }

    async function fixture(
      allowance = 0,
      contractFrom = '2026-01-01',
      eventTime = at,
      assignedPlan?: ServicePlanVersion,
    ) {
      const tenantId = randomUUID();
      await owner.tenant.create({
        data: {
          id: tenantId,
          name: 'Synthetic billing seller',
          slug: tenantId,
        },
      });
      const plan = assignedPlan ?? (await fixturePlan(tenantId, allowance));
      const tariff = await owner.serviceTariffVersion.create({
        data: {
          code: tenantId,
          versionNo: 1,
          effectiveFrom: new Date('2026-01-01'),
          status: 'DRAFT',
          publishedByPlatformUserId: adminId,
        },
      });
      await owner.serviceTariffLine.createMany({
        data: [
          { feeType: 'PICK_PACK_ORDER', unit: 'ORDER', unitPriceVnd: '8000' },
          { feeType: 'INBOUND_CARTON', unit: 'CARTON', unitPriceVnd: '20000' },
          { feeType: 'DISPOSAL', unit: 'UNIT', unitPriceVnd: '250' },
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
          agreementVersionRef: 'synthetic-ss999',
          planVersionId: plan.id,
          serviceTariffVersionId: tariff.id,
          freightTariffVersionId: freight.id,
          status: 'CONFIRMED',
          confirmedByPlatformUserId: adminId,
          confirmedAt: new Date('2026-01-01'),
          signedEvidenceKey: 'synthetic-contract-proof',
          effectiveFrom: new Date(contractFrom),
          depositRequiredVnd: '0',
          creditLimitVnd: '5000000',
          claimCapVnd: '1000000',
        },
      });
      async function intent(
        overrides: Partial<RecordServiceFee> = {},
        refId = randomUUID(),
        orderKind: 'SALES' | 'WITHDRAWAL' = 'SALES',
      ) {
        const input: RecordServiceFee = {
          tenantId,
          type: 'PICK_PACK_ORDER',
          qty: '1',
          refType: 'ORDER',
          refId,
          ...overrides,
        };
        const source = await owner.outboxEvent.create({
          data: {
            tenantId,
            ownerScope: 'TENANT',
            type: 'billing.service_requested',
            aggregateType: 'service_usage',
            aggregateId: input.refId,
            payload: {
              ...input,
              eventAt: eventTime,
              contractId: contract.id,
              orderKind,
            },
          },
        });
        return { input, evidence: { sourceEventId: source.id } };
      }
      return { tenantId, tariff, plan, contract, intent };
    }

    it('keeps charges and allowances identical across selected and empty service lists', async () => {
      const legacy = await fixturePlan('ENTERPRISE', 1);
      const admin: AuthPrincipal = {
        userId: adminId,
        tenantId: null,
        sessionId: randomUUID(),
        actorScope: 'PLATFORM',
        roles: ['ORCA_ADMIN'],
        permissions: [],
        email: 'admin@example.test',
        fullName: 'Synthetic Admin',
        phone: null,
        avatarUrl: null,
      };
      const config = new ConfigService();
      const artifacts = {} as PrivateArtifactStorage;
      const signNow = {} as SignNowPort;
      const catalog = new PlanCatalogService(
        app,
        signNow,
        artifacts,
        config,
        {} as PlatformStaffService,
      );
      const command = {
        code: 'ENTERPRISE' as const,
        name: 'Synthetic billing plan',
        monthlyFeeVnd: '7000000',
        salesOrderAllowance: 1,
        warehouseAllowance: 1,
        storageAllowanceM3: '1',
        effectiveFrom: '2026-01-01',
      };
      const selected = await catalog.createVersion(admin, {
        ...command,
        expectedVersionNo: 1,
        includedServices: [
          'PICK_PACK_ORDER',
          'INBOUND_CARTON',
          'INBOUND_CARTON',
        ],
      });
      await expect(
        catalog.createVersion(admin, {
          ...command,
          expectedVersionNo: 2,
          includedServices: ['Miễn phí đóng gói'],
        }),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.INVALID_INCLUDED_SERVICE_CODE',
      });
      expect(
        await owner.servicePlanVersion.count({
          where: { planId: legacy.planId },
        }),
      ).toBe(2);
      const empty = await catalog.createVersion(admin, {
        ...command,
        expectedVersionNo: 2,
        includedServices: [],
      });
      const versions = await owner.servicePlanVersion.findMany({
        where: { id: { in: [selected.id, empty.id] } },
        orderBy: { versionNo: 'asc' },
      });
      expect(versions.map((version) => version.includedServices)).toMatchObject(
        [
          {
            inboundCartonAllowance: '0',
            planServiceDisplay: {
              selections: [
                { code: 'INBOUND_CARTON' },
                { code: 'PICK_PACK_ORDER' },
              ],
            },
          },
          {
            inboundCartonAllowance: '0',
            planServiceDisplay: { selections: [] },
          },
        ],
      );

      const contracts = new SellerContractService(app, signNow, artifacts);
      const role = await owner.role.findUniqueOrThrow({
        where: { code: 'SELLER_OWNER' },
      });
      for (const version of [legacy, ...versions]) {
        expect(version.monthlyFeeVnd.equals(legacy.monthlyFeeVnd)).toBe(true);
        expect(version.warehouseAllowance).toBe(legacy.warehouseAllowance);
        expect(version.salesOrderAllowance).toBe(legacy.salesOrderAllowance);
        expect(
          version.storageAllowanceM3.equals(legacy.storageAllowanceM3),
        ).toBe(true);

        const f = await fixture(1, '2026-01-01', at, version);
        const carton = await f.intent({
          type: 'INBOUND_CARTON',
          refType: 'RECEIPT',
        });
        await expect(
          billing.record(carton.input, carton.evidence),
        ).resolves.toMatchObject({ amountVnd: '20000' });
        for (const amountVnd of ['0', '8000']) {
          const order = await f.intent();
          await expect(
            billing.record(order.input, order.evidence),
          ).resolves.toMatchObject({ amountVnd });
        }

        const userId = randomUUID();
        const email = `${userId}@example.test`;
        await owner.user.create({
          data: {
            id: userId,
            tenantId: f.tenantId,
            email,
            passwordHash: 'synthetic-no-login',
            fullName: 'Synthetic Owner',
            emailVerifiedAt: new Date('2026-01-01'),
          },
        });
        await owner.userRole.create({
          data: { tenantId: f.tenantId, userId, roleId: role.id },
        });
        const seller: AuthPrincipal = {
          ...admin,
          userId,
          email,
          tenantId: f.tenantId,
          actorScope: 'TENANT',
          roles: ['SELLER_OWNER'],
        };
        const result = await contracts.contracts(seller);
        expect(result.contracts).toMatchObject([
          { id: f.contract.id, planVersionId: version.id },
        ]);
        expect(result.contracts[0]?.includedServiceLabels).toEqual(
          version.id === selected.id
            ? [
                {
                  labelVi: 'Tiếp nhận thùng hàng nhập kho',
                  labelEn: 'Inbound carton receiving',
                },
                {
                  labelVi: 'Soạn và đóng gói đơn hàng',
                  labelEn: 'Order picking and packing',
                },
              ]
            : [],
        );
      }
    });

    it('keeps legacy plan text and the existing error for an unconfigured inbound allowance', async () => {
      const legacy = await fixturePlan(randomUUID(), 0, [
        'Historical packing description',
      ]);
      const f = await fixture(0, '2026-01-01', at, legacy);
      const carton = await f.intent({
        type: 'INBOUND_CARTON',
        refType: 'RECEIPT',
      });
      await expect(
        billing.record(carton.input, carton.evidence),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.INBOUND_ALLOWANCE_UNCONFIGURED',
      });
      const saved = await owner.servicePlanVersion.findUniqueOrThrow({
        where: { id: legacy.id },
      });
      expect(saved.includedServices).toEqual([
        'Historical packing description',
      ]);
    });
    it('uses worker credentials without superuser or RLS bypass', async () => {
      expect(
        await worker.$queryRaw`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`,
      ).toEqual([{ rolsuper: false, rolbypassrls: false }]);
    });
    it('uses the Vietnamese business date for a contract starting before UTC midnight', async () => {
      const f = await fixture(0, '2026-10-17', '2026-10-16T18:00:00.000Z');
      const source = await f.intent();
      expect(
        (await billing.record(source.input, source.evidence)).amountVnd,
      ).toBe('8000');
      expect(
        (
          await owner.serviceUsageMeter.findFirstOrThrow({
            where: { tenantId: f.tenantId },
          })
        ).periodKey,
      ).toBe('2026-10');
    });
    it('posts one fee, one debit and one quota increment under concurrent duplicate delivery', async () => {
      const f = await fixture();
      const source = await f.intent();
      const results = await Promise.all([
        billing.record(source.input, source.evidence),
        billing.record(source.input, source.evidence),
      ]);
      expect(results.map((r) => r.amountVnd)).toEqual(['8000', '8000']);
      expect(results.filter((r) => r.isReplay)).toHaveLength(1);
      expect(
        await owner.billableEvent.count({ where: { tenantId: f.tenantId } }),
      ).toBe(1);
      expect(
        (
          await owner.sellerLedgerEntry.findMany({
            where: { tenantId: f.tenantId },
          })
        ).map((row) => row.signedAmountVnd.toFixed(0)),
      ).toEqual(['-8000']);
      expect(
        (
          await owner.serviceUsageMeter.findFirstOrThrow({
            where: { tenantId: f.tenantId },
          })
        ).quantity.toString(),
      ).toBe('1');
    });
    it('gives exactly one included slot to two concurrent parent orders', async () => {
      const f = await fixture(1);
      const sources = await Promise.all([f.intent(), f.intent()]);
      const results = await Promise.all(
        sources.map((s) => billing.record(s.input, s.evidence)),
      );
      expect(results.map((r) => r.amountVnd).sort()).toEqual(['0', '8000']);
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(1);
      expect(
        (
          await owner.serviceUsageMeter.findFirstOrThrow({
            where: { tenantId: f.tenantId },
          })
        ).quantity.toString(),
      ).toBe('2');
    });
    it('replays the business effect across delivery IDs and ignores transport metadata and caller prices', async () => {
      const f = await fixture();
      const first = await f.intent();
      const decorated = {
        ...first.input,
        deliveryAttempt: 1,
        unitPriceVnd: '1',
      };
      const original = await billing.record(decorated, first.evidence);
      const retry = await f.intent(first.input);
      const redelivered = {
        ...retry.input,
        deliveryAttempt: 2,
        unitPriceVnd: '9',
      };

      expect(original.amountVnd).toBe('8000');
      expect(await billing.record(redelivered, retry.evidence)).toEqual({
        ...original,
        isReplay: true,
      });
      expect(
        await owner.billableEvent.count({ where: { tenantId: f.tenantId } }),
      ).toBe(1);
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(1);
      expect(
        (
          await owner.serviceUsageMeter.findFirstOrThrow({
            where: { tenantId: f.tenantId },
          })
        ).quantity.toString(),
      ).toBe('1');
    });
    it('keeps distinct fee types separate when they share a business reference UUID', async () => {
      const f = await fixture();
      const order = await f.intent();
      const receipt = await f.intent({
        type: 'INBOUND_CARTON',
        refType: 'RECEIPT',
        refId: order.input.refId,
      });

      expect(
        (await billing.record(order.input, order.evidence)).amountVnd,
      ).toBe('8000');
      expect(
        (await billing.record(receipt.input, receipt.evidence)).amountVnd,
      ).toBe('20000');
      expect(
        await owner.billableEvent.count({ where: { tenantId: f.tenantId } }),
      ).toBe(2);
    });
    it('replays a version-1 event without repricing or rewriting historical evidence', async () => {
      const f = await fixture(1);
      const source = await f.intent();
      const legacy = await owner.billableEvent.create({
        data: {
          tenantId: f.tenantId,
          feeType: source.input.type,
          refType: source.input.refType,
          refId: source.input.refId,
          componentKey: 'service-included-v1',
          eventAt: new Date(at),
          tariffVersionRef: f.tariff.id,
          serviceTariffVersionId: f.tariff.id,
          quantity: '1',
          unit: 'ORDER',
          unitPriceVnd: '0',
          amountVnd: '0',
          calculationSnapshot: {
            schemaVersion: 1,
            payloadHash: sha256(
              canonicalJson({
                ...source.input,
                eventAt: at,
                contractId: f.contract.id,
                orderKind: 'SALES',
              }),
            ),
          },
        },
      });
      await owner.serviceUsageMeter.create({
        data: {
          tenantId: f.tenantId,
          periodKey: '2026-10',
          feeType: source.input.type,
          quantity: '1',
        },
      });

      expect(await billing.record(source.input, source.evidence)).toEqual({
        eventIds: [legacy.id],
        amountVnd: '0',
        isReplay: true,
      });
      expect(
        (
          await owner.billableEvent.findUniqueOrThrow({
            where: { id: legacy.id },
          })
        ).calculationSnapshot,
      ).toEqual(legacy.calculationSnapshot);
      expect(
        (
          await owner.serviceUsageMeter.findFirstOrThrow({
            where: { tenantId: f.tenantId },
          })
        ).quantity.toString(),
      ).toBe('1');
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(0);
    });
    it('freezes the configured tariff rate for both included and chargeable components', async () => {
      const f = await fixture();
      const source = await f.intent({
        type: 'STORAGE_M3_DAY',
        refType: 'DAILY_STOCK',
        qty: '2',
      });
      const original = await billing.record(source.input, source.evidence);
      expect(await billing.record(source.input, source.evidence)).toEqual({
        ...original,
        isReplay: true,
      });
      const events = await owner.billableEvent.findMany({
        where: { tenantId: f.tenantId },
      });

      expect(events).toHaveLength(2);
      for (const event of events) {
        expect(event.calculationSnapshot).toMatchObject({
          schemaVersion: 2,
          tariff: {
            id: f.tariff.id,
            code: f.tariff.code,
            versionNo: 1,
            effectiveFrom: '2026-01-01T00:00:00.000Z',
            effectiveTo: null,
            rate: {
              feeType: 'STORAGE_M3_DAY',
              unit: 'M3_DAY',
              lowerBound: '0',
              upperBound: null,
              unitPriceVnd: '1000',
              rounding: 'CEIL_VND',
            },
          },
        });
      }
      expect(
        events.map((event) => event.unitPriceVnd.toFixed(0)).sort(),
      ).toEqual(['0', '1000']);
      const firstEvent = events[0];
      if (!firstEvent) throw new Error('Missing frozen billing evidence');
      await expect(
        owner.billableEvent.update({
          where: { id: firstEvent.id },
          data: { amountVnd: '1' },
        }),
      ).rejects.toThrow(/append-only/);
      await expect(
        owner.billableEvent.deleteMany({ where: { tenantId: f.tenantId } }),
      ).rejects.toThrow(/append-only/);
    });
    it('meters contracted disposal units exactly once from a durable source', async () => {
      const f = await fixture();
      const source = await f.intent({
        type: 'DISPOSAL',
        qty: '3',
        refType: 'DISPOSAL_TEST',
      });
      const billed = await billing.record(source.input, source.evidence);
      expect(billed.amountVnd).toBe('750');
      expect(await billing.record(source.input, source.evidence)).toMatchObject(
        { amountVnd: '750', isReplay: true },
      );
    });
    it('separates reference types but rejects changing a committed source or its quantity', async () => {
      const f = await fixture();
      const source = await f.intent({
        type: 'INBOUND_CARTON',
        refType: 'RECEIPT',
      });
      await billing.record(source.input, source.evidence);
      const conflict = await f.intent({ ...source.input, qty: '2' });
      await expect(
        billing.record(conflict.input, conflict.evidence),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.BILLING_REPLAY_CONFLICT' });
      const relabeled = await f.intent({
        ...source.input,
        refType: 'INBOUND_RECEIPT',
      });
      await expect(
        billing.record(relabeled.input, source.evidence),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.BILLING_SOURCE_MISMATCH' });
      const second = await billing.record(relabeled.input, relabeled.evidence);
      expect(second.isReplay).toBe(false);
      expect(await billing.record(relabeled.input, relabeled.evidence)).toEqual(
        {
          ...second,
          isReplay: true,
        },
      );
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(2);
    });
    it('rejects foreign seller evidence and application-role SYSTEM impersonation', async () => {
      const f = await fixture();
      const source = await f.intent();
      const other = await fixture();
      await expect(
        billing.record(
          { ...source.input, tenantId: other.tenantId },
          source.evidence,
        ),
      ).rejects.toBeDefined();
      await expect(
        new BillingFacade(app).record(source.input, source.evidence),
      ).rejects.toBeDefined();
      expect(
        await owner.billableEvent.count({
          where: { tenantId: { in: [f.tenantId, other.tenantId] } },
        }),
      ).toBe(0);
    });
    it('rolls back all financial effects when an effective rate is missing', async () => {
      const f = await fixture();
      const source = await f.intent({
        type: 'RETURN_HANDLING',
        qty: '1',
        refType: 'RETURN',
      });
      await expect(
        billing.record(source.input, source.evidence),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.TARIFF_RATE_UNAVAILABLE' });
      expect(
        await owner.billableEvent.count({ where: { tenantId: f.tenantId } }),
      ).toBe(0);
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(0);
      expect(
        await owner.serviceUsageMeter.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(0);
      expect(
        (
          await owner.outboxEvent.findUniqueOrThrow({
            where: { id: source.evidence.sourceEventId },
          })
        ).status,
      ).toBe('PENDING');
    });
    it('replays the frozen result after a new price version is published', async () => {
      const f = await fixture();
      const source = await f.intent();
      const original = await billing.record(source.input, source.evidence);
      const frozen = await owner.billableEvent.findMany({
        where: { tenantId: f.tenantId },
      });
      await owner.serviceTariffVersion.update({
        where: { id: f.tariff.id },
        data: { effectiveTo: new Date('2026-11-01') },
      });
      await owner.serviceTariffVersion.create({
        data: {
          code: f.tariff.code,
          versionNo: 2,
          effectiveFrom: new Date('2026-11-01'),
          status: 'PUBLISHED',
          publishedByPlatformUserId: adminId,
        },
      });
      expect(await billing.record(source.input, source.evidence)).toEqual({
        ...original,
        isReplay: true,
      });
      expect(
        await owner.billableEvent.findMany({ where: { tenantId: f.tenantId } }),
      ).toEqual(frozen);
      await expect(
        owner.serviceTariffLine.updateMany({
          where: { tariffVersionId: f.tariff.id },
          data: { unitPriceVnd: '1' },
        }),
      ).rejects.toBeDefined();
    });
    it('permits Accountant service tariff publication without granting plan publication', async () => {
      const actor: AuthPrincipal = {
        userId: accountantId,
        sessionId: randomUUID(),
        actorScope: 'PLATFORM',
        tenantId: null,
        roles: ['ORCA_ACCOUNTANT'],
        permissions: [],
        email: 'synthetic@example.test',
        fullName: 'Synthetic Accountant',
        phone: null,
        avatarUrl: null,
      };
      const service = new ServiceTariffService(app);
      const draft = await service.write(actor, {
        code: 'SS999_' + randomUUID().replaceAll('-', '').toUpperCase(),
        versionNo: 1,
        effectiveFrom: '2026-11-01T00:00:00Z',
        effectiveTo: null,
        reason: 'Synthetic reviewed tariff',
        lines: [
          {
            feeType: 'RETURN_HANDLING',
            unit: 'PARCEL',
            lowerBound: '0',
            upperBound: null,
            unitPriceVnd: '5000',
            rounding: 'CEIL_VND',
          },
        ],
      });
      const revised = await service.write(
        actor,
        {
          ...draft,
          expectedUpdatedAt: draft.updatedAt,
          reason: 'Correct reviewed draft rate',
          lines: draft.lines.map((line) => ({ ...line, unitPriceVnd: '5001' })),
        },
        draft.id,
      );
      expect(revised.lines[0]?.unitPriceVnd).toBe('5001');
      expect((await service.list(actor, { limit: 100 })).items).toEqual(
        expect.arrayContaining([revised]),
      );
      const published = await service.publish(actor, draft.id, {
        expectedUpdatedAt: revised.updatedAt,
        reason: 'Reviewed',
      });
      expect(published.status).toBe('PUBLISHED');
      const closed = await service.close(actor, draft.id, {
        expectedUpdatedAt: published.updatedAt,
        effectiveTo: '2026-12-01T00:00:00.000Z',
        reason: 'Prepare next price window',
      });
      expect(closed.effectiveTo).toBe('2026-12-01T00:00:00.000Z');
      expect(closed.lines).toEqual(published.lines);
      const audit = await owner.outboxEvent.findFirstOrThrow({
        where: { aggregateId: draft.id, type: 'service_tariff.updated' },
      });
      expect(audit.payload).toMatchObject({
        actorId: accountantId,
        reason: 'Correct reviewed draft rate',
        before: { lines: [{ unitPriceVnd: '5000' }] },
        after: { lines: [{ unitPriceVnd: '5001' }] },
      });
      await expect(
        service.write(
          actor,
          {
            code: draft.code,
            versionNo: 1,
            effectiveFrom: draft.effectiveFrom,
            effectiveTo: null,
            reason: 'Forbidden rewrite',
            lines: draft.lines,
            expectedUpdatedAt: draft.updatedAt,
          },
          draft.id,
        ),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.TARIFF_STALE_OR_PUBLISHED' });
      await expect(
        app.withOrcaContext(
          {
            actorScope: 'PLATFORM',
            platformUserId: accountantId,
            action: 'service_tariff.create',
          },
          (tx) =>
            tx.servicePlanVersion.create({
              data: {
                planId: randomUUID(),
                versionNo: 1,
                monthlyFeeVnd: '1',
                salesOrderAllowance: 0,
                storageAllowanceM3: '0',
                warehouseAllowance: 1,
                includedServices: {},
                effectiveFrom: new Date(),
                publishedByPlatformUserId: accountantId,
              },
            }),
        ),
      ).rejects.toBeDefined();
    });
    it('consumes a committed intent through the worker discovery path', async () => {
      const f = await fixture();
      const source = await f.intent();
      // Earlier rollback cases intentionally leave pending sources; isolate this discovery cycle
      // by changing delivery metadata, while keeping every source's immutable contents intact.
      await owner.outboxEvent.updateMany({
        where: {
          status: 'PENDING',
          id: { not: source.evidence.sourceEventId },
        },
        data: { availableAt: new Date('2099-01-01') },
      });
      expect(
        await new ServiceBillingOutboxService(worker, billing).processOne(),
      ).toBe(true);
      expect(
        (
          await owner.outboxEvent.findUniqueOrThrow({
            where: { id: source.evidence.sourceEventId },
          })
        ).status,
      ).toBe('PUBLISHED');
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(1);
    });
    it('charges withdrawal handling without consuming the sales-order allowance', async () => {
      const f = await fixture(500);
      const source = await f.intent({}, randomUUID(), 'WITHDRAWAL');
      expect(
        (await billing.record(source.input, source.evidence)).amountVnd,
      ).toBe('8000');
      expect(
        await owner.serviceUsageMeter.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(0);
    });
    it('shares the daily storage allowance across separate warehouse snapshots', async () => {
      const f = await fixture();
      const a = await f.intent({
        type: 'STORAGE_M3_DAY',
        qty: '0.75',
        refType: 'DAILY_SNAPSHOT',
      });
      const b = await f.intent({
        type: 'STORAGE_M3_DAY',
        qty: '0.75',
        refType: 'DAILY_SNAPSHOT',
      });
      const result = await Promise.all([
        billing.record(a.input, a.evidence),
        billing.record(b.input, b.evidence),
      ]);
      expect(result.map((row) => row.amountVnd).sort()).toEqual(['0', '500']);
      expect(
        (
          await owner.serviceUsageMeter.findFirstOrThrow({
            where: { tenantId: f.tenantId },
          })
        ).periodKey,
      ).toBe('2026-10-17');
    });
    it('dead-letters a malformed oldest intent without blocking later discovery', async () => {
      const f = await fixture();
      const source = await owner.outboxEvent.create({
        data: {
          tenantId: f.tenantId,
          ownerScope: 'TENANT',
          aggregateType: 'service_usage',
          aggregateId: randomUUID(),
          type: 'billing.service_requested',
          createdAt: new Date('2000-01-01'),
          payload: {},
        },
      });
      expect(
        await new ServiceBillingOutboxService(worker, billing).processOne(),
      ).toBe(true);
      const failed = await owner.outboxEvent.findUniqueOrThrow({
        where: { id: source.id },
      });
      expect(failed.status).toBe('FAILED');
      expect(failed.lastError).toBe('COMMERCIAL.BILLING_SOURCE_MALFORMED');
      expect(
        await owner.billableEvent.count({ where: { tenantId: f.tenantId } }),
      ).toBe(0);
    });
  },
);
