import 'reflect-metadata';
import { createHmac, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

import { PrismaService } from '@orca/db';
import {
  BillingNotificationSource,
  InvoiceQueryService,
  MonthlyInvoiceService,
  PayoutCommandService,
  PayoutQueryService,
  WeeklyPayoutService,
} from '@orca/billing';
import {
  SellerNotificationEdgeService,
  SellerNotificationService,
} from '@orca/fanout';
import { OrderNotificationSource } from '@orca/orders';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';
import { PrivateArtifactStorage } from '@orca/uploads';
import { Test } from '@nestjs/testing';
import { BillingClock } from '@orca/billing';
import { payoutPdfText } from '../../../testing/pdf-text';

const enabled = Boolean(process.env['BILLING_TEST_WORKER_URL']);
function url(name: string): string {
  const value = process.env[name];
  if (
    process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
    !value ||
    !new URL(value).pathname.endsWith('_test') ||
    !['127.0.0.1', 'localhost'].includes(new URL(value).hostname)
  )
    throw new Error('Explicit disposable loopback *_test database required');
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
const monday = new Date('2026-11-02T00:00:00Z'),
  tuesday = new Date('2026-11-02T23:00:00Z'),
  wednesday = new Date('2026-11-04T02:00:00Z');
(enabled ? describe : describe.skip)(
  'SS-1035 seller notifications with real PostgreSQL/RLS',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      worker: PrismaService,
      service: SellerNotificationService,
      billing: BillingNotificationSource,
      orders: OrderNotificationSource,
      commands: PayoutCommandService;
    let time = monday;
    const clock = { now: () => time };
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: url('BILLING_TEST_OWNER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: url('BILLING_TEST_APP_URL') } },
      });
      worker = new PrismaService({
        datasources: { db: { url: url('BILLING_TEST_WORKER_URL') } },
      });
      billing = new BillingNotificationSource(app);
      orders = new OrderNotificationSource(app);
      service = new SellerNotificationService(
        app,
        [billing, orders],
        'https://portal.example.test',
        clock.now,
      );
      const module = await Test.createTestingModule({
        providers: [
          PayoutCommandService,
          { provide: PrismaService, useValue: app },
          { provide: BillingClock, useValue: clock },
          {
            provide: PrivateArtifactStorage,
            useValue: {
              evidenceHash: jest.fn().mockResolvedValue('synthetic'),
            },
          },
        ],
      }).compile();
      commands = module.get(PayoutCommandService);
    });
    afterAll(async () => {
      await Promise.all([
        owner?.$disconnect(),
        app?.$disconnect(),
        worker?.$disconnect(),
      ]);
    });
    beforeEach(() => {
      time = monday;
    });
    const context = (actor: AuthPrincipal, op: 'read' | 'create' | 'update') =>
      orcaDatabaseContext(actor, `seller_notification.${op}`);
    async function seller(
      roleCode = 'SELLER_OWNER',
      tenantId: string = randomUUID(),
    ) {
      const userId = randomUUID();
      await owner.tenant.create({
        data: { id: tenantId, name: 'SS1035 synthetic seller', slug: tenantId },
      });
      await owner.user.create({
        data: {
          id: userId,
          tenantId,
          email: `${userId}@example.test`,
          passwordHash: 'synthetic-no-login',
          fullName: 'Synthetic Owner',
          emailVerifiedAt: monday,
        },
      });
      const role = await owner.role.findUniqueOrThrow({
        where: { code: roleCode },
      });
      await owner.userRole.create({
        data: { tenantId, userId, roleId: role.id },
      });
      const actor: AuthPrincipal = {
        ...accountant,
        actorScope: 'TENANT' as const,
        tenantId,
        userId,
        roles: [roleCode] as AuthPrincipal['roles'],
      };
      return { tenantId, userId, actor };
    }
    async function sent() {
      const f = await seller();
      await owner.sellerLedgerEntry.create({
        data: {
          id: randomUUID(),
          tenantId: f.tenantId,
          accountKind: 'OPERATING',
          entryType: 'COD_CREDIT',
          signedAmountVnd: '1000',
          sourceType: 'SYNTHETIC_HISTORICAL_SOURCE',
          sourceId: randomUUID(),
          componentKey: 'HISTORY',
          evidenceRef: 'synthetic historical verified credit',
          effectiveAt: new Date('2026-10-30T00:00:00Z'),
          postedAt: new Date('2026-10-30T00:00:00Z'),
        },
      });
      const generated = await new WeeklyPayoutService(worker, clock).generate(
        f.tenantId,
      );
      if (!generated) throw new Error('Expected Monday statement');
      await commands.send(accountant, generated.statementId, f.tenantId, {
        operationKey: randomUUID(),
        version: 1,
      });
      return { ...f, id: generated.statementId };
    }
    async function holdOrder(
      f: Awaited<ReturnType<typeof seller>>,
      status: 'ON_HOLD' | 'BACKORDER',
    ) {
      const order = await owner.order.create({
        data: {
          tenantId: f.tenantId,
          externalOrderCode: randomUUID(),
          sourceChannel: 'SYNTHETIC',
          recipientName: 'Synthetic Receiver',
          recipientPhone: '0900000000',
          recipientAddress: 'Synthetic address',
          toProvinceCode: '01',
          toWardCode: 'TEST',
          codAmount: '0',
          declaredValue: '0',
          totalAmount: '0',
          customerShippingFee: '0',
          shippingFeePayer: 'SENDER',
          status,
          holdReason: status === 'ON_HOLD' ? 'RISKY_COD' : null,
          backorderSince: status === 'BACKORDER' ? monday : null,
          createdAt: monday,
          updatedAt: monday,
        },
      });
      await owner.orderStatusHistory.create({
        data: {
          tenantId: f.tenantId,
          orderId: order.id,
          toStatus: status,
          changedAt: monday,
          changedBy: f.userId,
          actorScope: 'TENANT' as const,
        },
      });
      return { ...f, order };
    }
    async function held(status: 'ON_HOLD' | 'BACKORDER' = 'ON_HOLD') {
      return holdOrder(await seller(), status);
    }
    async function addHeldOrders(
      f: Awaited<ReturnType<typeof held>>,
      count: number,
    ) {
      const data = Array.from({ length: count }, () => ({
        ...f.order,
        id: randomUUID(),
        externalOrderCode: randomUUID(),
      }));
      await owner.order.createMany({ data });
      await owner.orderStatusHistory.createMany({
        data: data.map((order) => ({
          tenantId: f.tenantId,
          orderId: order.id,
          toStatus: 'ON_HOLD' as const,
          changedAt: monday,
          changedBy: f.userId,
          actorScope: 'TENANT' as const,
        })),
      });
    }
    async function commercial(tiered = false, monthlyFeeVnd = '7000000') {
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
      const actor: AuthPrincipal = {
        ...accountant,
        actorScope: 'TENANT' as const,
        tenantId,
        userId,
        roles: ['SELLER_OWNER'],
      };
      const invoiceId = await new MonthlyInvoiceService(worker, {
        now: () => new Date('2026-11-01T01:00:00Z'),
      }).subscribe(tenantId);
      if (!invoiceId) throw new Error('Expected a recurring invoice');
      return { tenantId, userId, actor, invoiceId };
    }

    it('delivers shared invoice and held-order tickets for different sellers without Owner credentials', async () => {
      const billed = await commercial();
      const order = await held();
      const key = 'synthetic-key-for-notification-integration';
      const ticketKey = 'synthetic-backend-signing-key';
      const invoices = new InvoiceQueryService(app, clock);
      const payouts = new PayoutQueryService(app);
      let now = time.valueOf();
      const edge = new SellerNotificationEdgeService(
        app,
        service,
        (scope, kind, id) =>
          (kind === 'invoice' ? invoices : payouts).pdfForNotification(
            scope,
            id,
          ),
        key,
        ticketKey,
        null,
        () => now,
      );
      const canary = new SellerNotificationEdgeService(
        app,
        service,
        () =>
          Promise.reject(
            new Error('Claim outside test tenant must not read documents'),
          ),
        key,
        ticketKey,
        billed.tenantId,
        () => now,
      );
      await expect(edge.poll('other-key', 'BILLING')).rejects.toMatchObject({
        code: 'SELLER_NOTIFICATION.EDGE_UNAUTHENTICATED',
      });
      for (const [family, expectedTopic, userId] of [
        ['BILLING', 'invoice.issued', billed.actor.userId],
        ['ORDERS', 'order.on_hold', order.actor.userId],
      ] as const) {
        const { items } = await edge.poll(key, family);
        expect(items).toHaveLength(1);
        const ticket = items[0]?.ticket ?? '';
        const claimRef = randomUUID();
        if (family === 'ORDERS') {
          expect((await canary.poll(key, 'ORDERS')).items).toEqual([]);
          await expect(
            canary.claim(key, ticket, claimRef),
          ).rejects.toMatchObject({
            code: 'SELLER_NOTIFICATION.EDGE_UNAUTHENTICATED',
          });
        }
        await expect(
          edge.claim(key, `${ticket}x`, claimRef),
        ).rejects.toMatchObject({
          code: 'SELLER_NOTIFICATION.EDGE_UNAUTHENTICATED',
        });
        const [payload] = ticket.split('.');
        const forged = createHmac('sha256', key)
          .update(`orca:seller-notice:v1:${payload}`)
          .digest('base64url');
        await expect(
          edge.claim(key, `${payload}.${forged}`, claimRef),
        ).rejects.toMatchObject({
          code: 'SELLER_NOTIFICATION.EDGE_UNAUTHENTICATED',
        });
        const result = await edge.claim(key, ticket, claimRef);
        expect(result).toMatchObject({
          shouldSend: true,
          notice: {
            payload: { topic: expectedTopic },
            recipient: `${userId}@example.test`,
          },
        });
        if (!result.shouldSend)
          throw new Error('Expected a successful integration claim');
        if (family === 'BILLING') {
          expect(
            Buffer.from(result.documentBase64 ?? '', 'base64')
              .subarray(0, 5)
              .toString(),
          ).toBe('%PDF-');
        } else {
          expect(result.documentBase64).toBeNull();
        }
        await expect(edge.claim(key, ticket, randomUUID())).resolves.toEqual({
          shouldSend: false,
        });
        await expect(
          edge.outcome(key, ticket, randomUUID(), 'DELIVERED'),
        ).rejects.toMatchObject({
          code: 'SELLER_NOTIFICATION.CLAIM_CONFLICT',
        });
        await expect(
          edge.outcome(key, ticket, claimRef, 'DELIVERED'),
        ).resolves.toEqual({ status: 'DELIVERED' });
        expect((await edge.poll(key, family)).items).toHaveLength(0);
        now += 15 * 60_000;
        await expect(edge.claim(key, ticket, claimRef)).rejects.toMatchObject({
          code: 'SELLER_NOTIFICATION.EDGE_UNAUTHENTICATED',
        });
      }
    });

    it('captures invoice intents exactly once under concurrent refresh and pairs each with an outbound event', async () => {
      const f = await commercial();
      const results = await Promise.all([
        service.refresh(context(f.actor, 'create'), 'BILLING'),
        service.refresh(context(f.actor, 'create'), 'BILLING'),
      ]);
      expect(results.reduce((n, r) => n + r.captured, 0)).toBe(1);
      const rows = await owner.sellerNotification.findMany({
        where: { tenantId: f.tenantId },
      });
      expect(rows).toHaveLength(1);
      const event = await owner.outboxEvent.findUniqueOrThrow({
        where: { id: rows[0]?.id },
      });
      expect(event).toMatchObject({
        type: 'seller.notification_requested',
        payload: expect.objectContaining({
          payload: expect.objectContaining({
            topic: 'invoice.issued',
            resourceId: f.invoiceId,
          }),
        }),
      });
      expect(
        await owner.invoice.count({ where: { tenantId: f.tenantId } }),
      ).toBe(1);
    });
    it('rolls back the whole notice and outbox batch when one notice has no paired event', async () => {
      const f = await seller();
      const pairedId = randomUUID();
      const unpairedId = randomUUID();
      const timestamp = monday.toISOString();
      const payloadFor = (id: string) => ({
        topic: 'order.on_hold',
        resourceId: id,
        sourceVersion: '1',
        occurredAt: timestamp,
        notBefore: timestamp,
        expiresAt: null,
      });
      let stagedBatch = false;
      await expect(
        app.withOrcaActor(context(f.actor, 'create'), async (tx) => {
          await tx.sellerNotification.createMany({
            data: [pairedId, unpairedId].map((id) => ({
              id,
              tenantId: f.tenantId,
              dedupKey: `order.on_hold:${id}:1`,
              family: 'ORDERS',
              payload: payloadFor(id),
            })),
          });
          await tx.outboxEvent.createMany({
            data: [
              {
                id: pairedId,
                tenantId: f.tenantId,
                ownerScope: 'TENANT',
                aggregateType: 'seller_notification',
                aggregateId: pairedId,
                type: 'seller.notification_requested',
                schemaVersion: 1,
                createdAt: monday,
                payload: {
                  eventId: pairedId,
                  eventType: 'seller.notification_requested',
                  schemaVersion: 1,
                  occurredAt: timestamp,
                  recordedAt: timestamp,
                  ownerScope: 'TENANT',
                  tenantId: f.tenantId,
                  warehouseId: null,
                  payload: payloadFor(pairedId),
                },
              },
            ],
          });
          stagedBatch = true;
        }),
      ).rejects.toThrow();
      expect(stagedBatch).toBe(true);
      expect(
        await owner.sellerNotification.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(0);
      expect(await owner.outboxEvent.count({ where: { id: pairedId } })).toBe(
        0,
      );
    });
    it('isolates other sellers and denies staff and revoked Owners using actual RLS', async () => {
      const f = await commercial();
      await service.refresh(context(f.actor, 'create'), 'BILLING');
      const notice = await owner.sellerNotification.findFirstOrThrow({
        where: { tenantId: f.tenantId },
      });
      const other = await seller(),
        staff = await seller('SELLER_STAFF');
      await expect(
        service.get(notice.id, context(other.actor, 'read')),
      ).rejects.toMatchObject({ code: 'SELLER_NOTIFICATION.NOT_FOUND' });
      await expect(
        service.pending(
          {
            actorScope: 'TENANT' as const,
            tenantId: staff.tenantId,
            sellerUserId: staff.userId,
            action: 'seller_notification.read',
          },
          'BILLING',
        ),
      ).rejects.toMatchObject({ code: 'SELLER_NOTIFICATION.FORBIDDEN' });
      await owner.userRole.deleteMany({
        where: { tenantId: f.tenantId, userId: f.userId },
      });
      await expect(
        service.pending(context(f.actor, 'read'), 'BILLING', 2),
      ).rejects.toMatchObject({ code: 'SELLER_NOTIFICATION.FORBIDDEN' });
      await expect(
        service.claim(notice.id, randomUUID(), context(f.actor, 'update')),
      ).rejects.toMatchObject({ code: 'SELLER_NOTIFICATION.FORBIDDEN' });
    });
    it('claims once concurrently and preserves UNKNOWN without another send permit or mutable source', async () => {
      const f = await commercial();
      await service.refresh(context(f.actor, 'create'), 'BILLING');
      const notice = await owner.sellerNotification.findFirstOrThrow({
          where: { tenantId: f.tenantId },
        }),
        claimRef = randomUUID();
      const claims = await Promise.all([
        service.claim(notice.id, claimRef, context(f.actor, 'update')),
        service.claim(notice.id, claimRef, context(f.actor, 'update')),
      ]);
      expect(claims.filter((r) => r.shouldSend)).toHaveLength(1);
      expect(claims.find((r) => r.shouldSend)?.recipient).toBe(
        `${f.userId}@example.test`,
      );
      await service.outcome(
        notice.id,
        claimRef,
        'UNKNOWN',
        context(f.actor, 'update'),
      );
      await expect(
        service.claim(notice.id, claimRef, context(f.actor, 'update')),
      ).resolves.toMatchObject({ shouldSend: false, recipient: null });
      await expect(
        app.withOrcaActor(context(f.actor, 'update'), (tx) =>
          tx.sellerNotification.update({
            where: { id: notice.id },
            data: { status: 'PENDING' },
          }),
        ),
      ).rejects.toThrow();
      await expect(
        app.withOrcaActor(context(f.actor, 'update'), (tx) =>
          tx.sellerNotification.update({
            where: { id: notice.id },
            data: { payload: { fake: true } },
          }),
        ),
      ).rejects.toThrow();
      expect(
        JSON.stringify(await service.get(notice.id, context(f.actor, 'read'))),
      ).not.toContain('@example.test');
    });
    it('uses the Vietnam due-minus-two date and skips an invoice fully paid after capture', async () => {
      const f = await commercial();
      const actor = {
        actorScope: 'TENANT' as const,
        tenantId: f.tenantId,
        sellerUserId: f.userId,
      };
      expect(
        (await billing.discover(actor, new Date('2026-11-05T16:59:59Z'))).some(
          (c) => c.topic === 'invoice.due_soon',
        ),
      ).toBe(false);
      time = new Date('2026-11-05T17:00:00Z');
      expect(
        (await billing.discover(actor, time)).some(
          (c) => c.topic === 'invoice.due_soon',
        ),
      ).toBe(true);
      await service.refresh(context(f.actor, 'create'), 'BILLING');
      const notice = await owner.sellerNotification.findFirstOrThrow({
        where: {
          tenantId: f.tenantId,
          dedupKey: { startsWith: 'invoice.due_soon:' },
        },
      });
      const obligation = await owner.paymentObligation.findFirstOrThrow({
        where: { tenantId: f.tenantId, invoiceId: f.invoiceId },
      });
      const receipt = await owner.paymentTransaction.create({
        data: {
          tenantId: f.tenantId,
          provider: 'SYNTHETIC',
          environment: 'SANDBOX',
          merchantRef: 'SS1035',
          internalReference: randomUUID(),
          amountVnd: obligation.amountDueVnd,
          currency: 'VND',
          status: 'VERIFIED',
          verifiedAt: time,
          verifiedByPlatformUserId: accountant.userId,
          bankReference: randomUUID(),
          evidenceKey: 'synthetic-not-real-payment',
        },
      });
      await owner.paymentAllocation.create({
        data: {
          tenantId: f.tenantId,
          paymentTransactionId: receipt.id,
          paymentObligationId: obligation.id,
          amountVnd: obligation.amountDueVnd,
          allocationReference: randomUUID(),
        },
      });
      await expect(
        service.claim(notice.id, randomUUID(), context(f.actor, 'update')),
      ).resolves.toMatchObject({ status: 'SUPPRESSED', shouldSend: false });
      expect(
        (await billing.discover(actor, new Date('2026-11-06T17:00:00Z'))).some(
          (c) => c.topic === 'invoice.due_soon',
        ),
      ).toBe(false);
    });
    it('reminds only still-SENT statements from Tuesday 06:00 until the exclusive review deadline', async () => {
      const f = await sent(),
        actor = {
          actorScope: 'TENANT' as const,
          tenantId: f.tenantId,
          sellerUserId: f.userId,
        };
      expect(
        (await billing.discover(actor, new Date(tuesday.getTime() - 1))).some(
          (c) => c.topic === 'payout.review_reminder',
        ),
      ).toBe(false);
      time = tuesday;
      await service.refresh(context(f.actor, 'create'), 'BILLING');
      const notice = await owner.sellerNotification.findFirstOrThrow({
        where: {
          tenantId: f.tenantId,
          dedupKey: { startsWith: 'payout.review_reminder:' },
        },
      });
      await commands.confirm(f.actor, f.id, undefined, {
        operationKey: randomUUID(),
        version: 2,
      });
      await expect(
        service.claim(notice.id, randomUUID(), context(f.actor, 'update')),
      ).resolves.toMatchObject({ status: 'SUPPRESSED', shouldSend: false });
      expect(
        (await billing.discover(actor, new Date('2026-11-03T17:00:00Z'))).some(
          (c) => c.topic === 'payout.review_reminder',
        ),
      ).toBe(false);
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId, entryType: 'PAYOUT' },
        }),
      ).toBe(0);
    });
    it('projects historical approval without a transfer and exports only scoped statement evidence', async () => {
      const f = await sent();
      await commands.confirm(f.actor, f.id, undefined, {
        operationKey: randomUUID(),
        version: 2,
      });
      time = wednesday;
      // Seed an approval that predates the withdrawal cutover, using the migration role.
      await owner.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.actor_scope', 'PLATFORM', true),
          set_config('app.platform_user', ${accountant.userId}, true)`;
        await tx.payoutStatement.update({
          where: { id: f.id },
          data: {
            status: 'APPROVED',
            approvedAmountVnd: '1000',
            approvedAt: time,
            approvedByPlatformUserId: accountant.userId,
            version: { increment: 1 },
          },
        });
      });
      await service.refresh(context(f.actor, 'create'), 'BILLING');
      const pending = await service.pending(
        context(f.actor, 'read'),
        'BILLING',
      );
      expect(pending.items.map((n) => n.payload.topic)).toEqual([
        'payout.approved',
      ]);
      const bytes = await new PayoutQueryService(app).pdf(f.actor, f.id);
      expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
      const text = payoutPdfText(bytes).flat().join('\n');
      expect(text).toContain(
        'Duyệt chi không phải bằng chứng thanh toán. Tra cứu chuyển khoản trên Portal.',
      );
      expect(text).not.toContain('evidence_key');
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId, entryType: 'PAYOUT' },
        }),
      ).toBe(0);
      const other = await seller();
      await expect(
        new PayoutQueryService(app).pdf(other.actor, f.id),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_NOT_FOUND' });
    });
    it.each(['ON_HOLD', 'BACKORDER'] as const)(
      'delivers %s references and one 24-hour follow-up without performing an order decision',
      async (status) => {
        const f = await held(status),
          actor = {
            actorScope: 'TENANT' as const,
            tenantId: f.tenantId,
            sellerUserId: f.userId,
          };
        const before = await orders.discover(
          actor,
          new Date(monday.getTime() + 86400000 - 1),
        );
        expect(before).toHaveLength(1);
        time = new Date(monday.getTime() + 86400000);
        await service.refresh(context(f.actor, 'create'), 'ORDERS');
        const pending = await service.pending(
          context(f.actor, 'read'),
          'ORDERS',
        );
        expect(pending.items).toHaveLength(1);
        expect(
          pending.items.some((n) =>
            n.payload.topic.endsWith(
              status === 'ON_HOLD' ? 'hold_reminder' : 'backorder_followup',
            ),
          ),
        ).toBe(true);
        expect(pending.items.every((n) => n.pdfPath === null)).toBe(true);
        await owner.orderStatusHistory.create({
          data: {
            tenantId: f.tenantId,
            orderId: f.order.id,
            fromStatus: status,
            toStatus: status,
            changedAt: new Date(time.getTime() + 1000),
            changedBy: f.userId,
            actorScope: 'TENANT' as const,
          },
        });
        await expect(
          service.refresh(context(f.actor, 'create'), 'ORDERS'),
        ).resolves.toMatchObject({ captured: 0 });
        await owner.order.update({
          where: { id: f.order.id },
          data: {
            status: 'VALIDATED',
            holdReason: null,
            backorderSince: null,
            version: 2,
          },
        });
        for (const notice of pending.items)
          await expect(
            service.claim(notice.id, randomUUID(), context(f.actor, 'update')),
          ).resolves.toMatchObject({ shouldSend: false, status: 'SUPPRESSED' });
        expect(
          (await owner.order.findUniqueOrThrow({ where: { id: f.order.id } }))
            .status,
        ).toBe('VALIDATED');
        expect(
          await owner.inventoryReservation.count({
            where: { tenantId: f.tenantId },
          }),
        ).toBe(0);
      },
    );
    it('lets the existing fanout worker see only its new delivery intent, not seller recipient rows', async () => {
      const f = await commercial();
      await service.refresh(context(f.actor, 'create'), 'BILLING');
      const events = await worker.withSystemJobContext(
        'fanout_webhook',
        'outbox.read',
        (tx) =>
          tx.outboxEvent.findMany({
            where: {
              tenantId: f.tenantId,
              type: 'seller.notification_requested',
            },
          }),
        { tenantId: f.tenantId },
      );
      expect(events).toHaveLength(1);
      await expect(
        worker.withSystemJobContext(
          'fanout_webhook',
          'outbox.read',
          (tx) =>
            tx.sellerNotification.findMany({ where: { tenantId: f.tenantId } }),
          { tenantId: f.tenantId },
        ),
      ).rejects.toThrow();
    });
    it('advances bounded discovery beyond 100 captured invoices or order episodes', async () => {
      const f = await held();
      await addHeldOrders(f, 100);
      const first = await service.refresh(context(f.actor, 'create'), 'ORDERS');
      const second = await service.refresh(
        context(f.actor, 'create'),
        'ORDERS',
      );
      expect(first).toEqual({ captured: 100, hasMore: true });
      expect(second).toEqual({ captured: 1, hasMore: false });
      expect(
        await owner.sellerNotification.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(101);
    });

    it('bounds poll work on empty, sparse and busy seller pages while retaining pagination', async () => {
      const tenantIdAt = (index: number) =>
        `ffffffff-ffff-4fff-8fff-${String(index).padStart(12, '0')}`;
      const firstSeller = await seller('SELLER_OWNER', tenantIdAt(1));
      for (let index = 2; index <= 11; index++) {
        await seller('SELLER_OWNER', tenantIdAt(index));
      }
      const key = 'synthetic-edge-key-for-poll-benchmark';
      const edge = new SellerNotificationEdgeService(
        app,
        service,
        () => Promise.reject(new Error('Poll does not read documents')),
        key,
        'synthetic-poll-benchmark-ticket-signing-key',
      );
      const transaction = jest.spyOn(app, 'withOrcaContext');
      const sampleCount = 20;
      const warmupCount = 2;
      const measurePage = async (
        label: string,
        expectedTickets: number,
        preparePage?: () => Promise<void>,
      ) => {
        const durationsMs: number[] = [];
        const transactionCounts = new Set<number>();
        for (let sample = 0; sample < warmupCount + sampleCount; sample++) {
          await preparePage?.();
          transaction.mockClear();
          const startedAt = performance.now();
          const page = await edge.poll(key, 'ORDERS', tenantIdAt(0));
          const durationMs = performance.now() - startedAt;
          expect(page.items).toHaveLength(expectedTickets);
          expect(page.deferredSellers).toBe(0);
          expect(page.nextCursor).toBe(tenantIdAt(10));
          if (sample >= warmupCount) {
            durationsMs.push(durationMs);
            transactionCounts.add(transaction.mock.calls.length);
          }
        }
        durationsMs.sort((a, b) => a - b);
        const percentile = (p: number) =>
          durationsMs[Math.ceil(sampleCount * p) - 1]?.toFixed(2);
        process.stdout.write(
          `Seller notice poll ${label}, samples=${durationsMs.length}, p50=${percentile(0.5)}ms, p95=${percentile(0.95)}ms, transactions=${[...transactionCounts].join(',')}\n`,
        );
        return [...transactionCounts];
      };

      try {
        const empty = await measurePage('empty', 0);
        const f = await holdOrder(firstSeller, 'ON_HOLD');
        await service.refresh(context(f.actor, 'create'), 'ORDERS');
        const sparse = await measurePage('one pending', 1);
        const busy = await measurePage('20 new', 2, () => addHeldOrders(f, 20));
        const firstPending = await owner.sellerNotification.findMany({
          where: { tenantId: f.tenantId, family: 'ORDERS', status: 'PENDING' },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 2,
          select: { id: true },
        });
        const firstPage = await edge.poll(key, 'ORDERS', tenantIdAt(0));
        expect(
          firstPage.items.map(({ ticket }) => {
            const [payload] = ticket.split('.');
            if (!payload) throw new Error('Expected signed ticket payload');
            return JSON.parse(Buffer.from(payload, 'base64url').toString()).id;
          }),
        ).toEqual(firstPending.map(({ id }) => id));
        expect(await edge.poll(key, 'ORDERS', tenantIdAt(10))).toEqual({
          items: [],
          deferredSellers: 0,
          nextCursor: null,
        });
        expect(empty).toEqual([31]);
        expect(sparse).toEqual([31]);
        expect(busy).toEqual([32]);
      } finally {
        transaction.mockRestore();
      }
    }, 30_000);
  },
);
