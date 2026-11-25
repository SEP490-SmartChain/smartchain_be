import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';
import { PrivateArtifactStorage } from '@orca/uploads';
import { Test } from '@nestjs/testing';

import { BillingClock } from './billing-clock';
import { PayoutCommandService } from './payout-command.service';
import { PayoutQueryService } from './payout-query.service';
import { WeeklyPayoutService } from './weekly-payout.service';
import { LedgerFacade } from './ledger-facade.service';
import { CloseoutSettlementService } from './closeout-settlement.service';
import { CommercialLifecycleService } from './commercial-lifecycle.service';
import { OnDemandPayoutService } from './on-demand-payout.service';

const enabled = Boolean(process.env['BILLING_TEST_WORKER_URL']);
function url(name: string): string {
  const value = process.env[name];
  if (
    process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
    !value ||
    !new URL(value).pathname.endsWith('_test') ||
    !['localhost', '127.0.0.1'].includes(new URL(value).hostname)
  )
    throw new Error('Use an explicit disposable loopback *_test database.');
  return value;
}
const monday = new Date('2026-11-01T23:00:00Z'),
  wednesday = new Date('2026-11-04T02:00:00Z');
const accountant: AuthPrincipal = {
  actorScope: 'PLATFORM',
  tenantId: null,
  userId: '00000300-0000-0000-0000-000000000005',
  sessionId: randomUUID(),
  roles: ['ORCA_ACCOUNTANT'],
  permissions: [],
  email: 'synthetic@example.test',
  fullName: 'Synthetic Accountant',
  phone: null,
  avatarUrl: null,
};
(enabled ? describe : describe.skip)(
  'SS-1012 payout workflow with actual PostgreSQL RLS',
  () => {
    let ownerDb: PrismaClient, app: PrismaService, worker: PrismaService;
    const clock = { now: jest.fn(() => monday) };
    // Storage is a boundary fake. All authorization, financial writes and constraints use real PostgreSQL.
    const artifacts = {
      evidenceHash: jest.fn().mockResolvedValue('synthetic-evidence-hash'),
    };
    let commands: PayoutCommandService,
      weekly: WeeklyPayoutService,
      closeout: CloseoutSettlementService;
    beforeAll(async () => {
      ownerDb = new PrismaClient({
        datasources: { db: { url: url('BILLING_TEST_OWNER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: url('BILLING_TEST_APP_URL') } },
      });
      worker = new PrismaService({
        datasources: { db: { url: url('BILLING_TEST_WORKER_URL') } },
      });
      weekly = new WeeklyPayoutService(worker, clock);
      const module = await Test.createTestingModule({
        providers: [
          PayoutCommandService,
          CloseoutSettlementService,
          { provide: PrismaService, useValue: app },
          { provide: BillingClock, useValue: clock },
          { provide: PrivateArtifactStorage, useValue: artifacts },
        ],
      }).compile();
      commands = module.get(PayoutCommandService);
      closeout = module.get(CloseoutSettlementService);
    });
    afterAll(async () => {
      await Promise.all([
        ownerDb?.$disconnect(),
        app?.$disconnect(),
        worker?.$disconnect(),
      ]);
    });
    beforeEach(() => {
      clock.now.mockReturnValue(monday);
      artifacts.evidenceHash.mockClear();
    });
    async function fixture() {
      const tenantId = randomUUID(),
        userId = randomUUID();
      await ownerDb.tenant.create({
        data: { id: tenantId, name: 'Synthetic payout seller', slug: tenantId },
      });
      await ownerDb.user.create({
        data: {
          id: userId,
          tenantId,
          email: `${userId}@example.test`,
          fullName: 'Synthetic Owner',
          passwordHash: 'synthetic-no-login',
          emailVerifiedAt: monday,
        },
      });
      const role = await ownerDb.role.findUniqueOrThrow({
        where: { code: 'SELLER_OWNER' },
      });
      await ownerDb.userRole.create({
        data: { tenantId, userId, roleId: role.id },
      });
      for (const [entryType, amount] of [
        ['COD_CREDIT', '1000'],
        ['FEE', '-100'],
      ] as const)
        await ownerDb.sellerLedgerEntry.create({
          data: {
            id: randomUUID(),
            tenantId,
            accountKind: 'OPERATING',
            entryType,
            signedAmountVnd: amount,
            sourceType: 'SYNTHETIC_HISTORICAL_SOURCE',
            sourceId: randomUUID(),
            componentKey: 'HISTORY',
            evidenceRef: 'synthetic historical fixture; not a bank transfer',
            effectiveAt: new Date('2026-10-30T00:00:00Z'),
            postedAt: new Date('2026-10-30T00:00:00Z'),
          },
        });
      const actor: AuthPrincipal = {
        ...accountant,
        actorScope: 'TENANT',
        tenantId,
        userId,
        roles: ['SELLER_OWNER'],
      };
      return { tenantId, actor };
    }
    async function sent() {
      const f = await fixture();
      const generated = await weekly.generate(f.tenantId);
      if (!generated) throw new Error('Expected Monday statement');
      const id = generated.statementId;
      expect(
        await ownerDb.payoutStatement.findUniqueOrThrow({ where: { id } }),
      ).toMatchObject({ status: 'SENT', version: 2, sentAt: monday });
      return { ...f, id };
    }
    it('pays an on-demand statement with the real clock once and excludes its sources from weekly capture', async () => {
      const f = await fixture();
      const realClock = new BillingClock();
      const onDemand = new OnDemandPayoutService(app, realClock);
      const liveModule = await Test.createTestingModule({
        providers: [
          PayoutCommandService,
          { provide: PrismaService, useValue: app },
          { provide: BillingClock, useValue: realClock },
          { provide: PrivateArtifactStorage, useValue: artifacts },
        ],
      }).compile();
      const liveCommands = liveModule.get(PayoutCommandService);
      const command = {
        operationKey: randomUUID(),
        periodFrom: '2026-10-30T00:00:00+07:00',
        periodTo: '2026-10-30T12:00:00+07:00',
      };

      const created = await onDemand.create(accountant, f.tenantId, command);
      expect(
        await ownerDb.payoutStatement.findUniqueOrThrow({
          where: { id: created.statementId },
        }),
      ).toMatchObject({
        periodStart: new Date('2026-10-30T00:00:00Z'),
        periodEnd: new Date('2026-10-31T00:00:00Z'),
        cutoffAt: new Date('2026-10-30T05:00:00Z'),
      });
      await expect(
        onDemand.create(accountant, f.tenantId, command),
      ).resolves.toEqual(created);
      await expect(
        liveCommands.approve(accountant, created.statementId, f.tenantId, {
          operationKey: randomUUID(),
          version: 2,
        }),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_APPROVAL_NOT_DUE' });
      await liveCommands.confirm(f.actor, created.statementId, undefined, {
        operationKey: randomUUID(),
        version: 2,
      });
      await liveCommands.approve(accountant, created.statementId, f.tenantId, {
        operationKey: randomUUID(),
        version: 3,
      });
      const transfer = {
        operationKey: randomUUID(),
        version: 4,
        amountVnd: '900',
        bankReference: randomUUID(),
        evidenceKey: `tenants/${f.tenantId}/contracts/${randomUUID()}/payout-${created.statementId}-${randomUUID()}.pdf`,
        transferredAt: realClock.now().toISOString(),
      };
      const paid = await liveCommands.pay(
        accountant,
        created.statementId,
        f.tenantId,
        transfer,
      );
      expect(paid.status).toBe('PAID');
      await expect(
        liveCommands.pay(accountant, created.statementId, f.tenantId, transfer),
      ).resolves.toEqual(paid);
      expect(
        await ownerDb.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId, entryType: 'PAYOUT' },
        }),
      ).toBe(1);
      await expect(
        onDemand.create(accountant, f.tenantId, {
          ...command,
          operationKey: randomUUID(),
        }),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.ON_DEMAND_NOTHING_TO_SETTLE',
      });
      const generated = await weekly.generate(f.tenantId);
      if (!generated) throw new Error('Expected weekly capture');
      expect(
        await ownerDb.payoutLine.count({
          where: { statementId: generated.statementId },
        }),
      ).toBe(0);
    });
    it('commits one reviewed payout under restricted actors and replays without another money effect', async () => {
      const f = await sent();
      await commands.confirm(f.actor, f.id, undefined, {
        operationKey: randomUUID(),
        version: 2,
      });
      clock.now.mockReturnValue(wednesday);
      await commands.approve(accountant, f.id, f.tenantId, {
        operationKey: randomUUID(),
        version: 3,
      });
      expect(
        await ownerDb.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId, entryType: 'PAYOUT' },
        }),
      ).toBe(0);
      const payload = {
        operationKey: randomUUID(),
        version: 4,
        amountVnd: '900',
        bankReference: randomUUID(),
        evidenceKey: `tenants/${f.tenantId}/contracts/${randomUUID()}/payout-${f.id}-${randomUUID()}.pdf`,
        transferredAt: wednesday.toISOString(),
      };

      const paid = await commands.pay(accountant, f.id, f.tenantId, payload);
      expect(paid.status).toBe('PAID');
      await expect(
        commands.pay(accountant, f.id, f.tenantId, payload),
      ).resolves.toEqual(paid);
      expect(
        await ownerDb.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId, entryType: 'PAYOUT' },
        }),
      ).toBe(1);
      expect(
        await ownerDb.payoutTransfer.count({
          where: { tenantId: f.tenantId, status: 'CONFIRMED' },
        }),
      ).toBe(1);
      expect(
        (
          await ownerDb.sellerLedgerEntry.aggregate({
            where: { tenantId: f.tenantId, accountKind: 'OPERATING' },
            _sum: { signedAmountVnd: true },
          })
        )._sum.signedAmountVnd?.toFixed(0),
      ).toBe('0');
      expect(artifacts.evidenceHash).toHaveBeenCalledTimes(1);
      const detail = await new PayoutQueryService(app).detail(f.actor, f.id);
      expect(detail).toMatchObject({
        status: 'PAID',
        review: {
          openDisputeCount: 0,
          disputedCreditsVnd: '0',
          disputedDebitsVnd: '0',
        },
        transfer: {
          id: paid.transferId,
          bankReference: payload.bankReference,
          amountVnd: '900',
          confirmedAt: wednesday.toISOString(),
        },
      });
      expect(JSON.stringify(detail)).not.toContain(payload.evidenceKey);
    });
    it('isolates another seller and enforces Owner-only review with actual RLS', async () => {
      const f = await sent(),
        foreign = await fixture();
      await expect(
        commands.confirm(foreign.actor, f.id, undefined, {
          operationKey: randomUUID(),
          version: 2,
        }),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_NOT_FOUND' });
      const rows = await app.withOrcaActor(
        orcaDatabaseContext(foreign.actor, 'finance.read'),
        (tx) =>
          tx.payoutStatement.findMany({ where: { tenantId: f.tenantId } }),
      );
      expect(rows).toEqual([]);
      const before = await ownerDb.payoutStatement.findUniqueOrThrow({
        where: { id: f.id },
      });
      expect(before.status).toBe('SENT');
    });
    it('rolls back a failed transfer including receipt, lines, header and ledger', async () => {
      const f = await sent();
      await commands.confirm(f.actor, f.id, undefined, {
        operationKey: randomUUID(),
        version: 2,
      });
      clock.now.mockReturnValue(wednesday);
      await commands.approve(accountant, f.id, f.tenantId, {
        operationKey: randomUUID(),
        version: 3,
      });
      const operationKey = randomUUID();

      await expect(
        commands.pay(accountant, f.id, f.tenantId, {
          operationKey,
          version: 4,
          amountVnd: '899',
          bankReference: randomUUID(),
          evidenceKey: `tenants/${f.tenantId}/contracts/${randomUUID()}/payout-${f.id}-${randomUUID()}.pdf`,
          transferredAt: wednesday.toISOString(),
        }),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_TRANSFER_INVALID' });
      expect(
        await ownerDb.payoutOperation.count({
          where: { tenantId: f.tenantId, reference: operationKey },
        }),
      ).toBe(0);
      expect(
        await ownerDb.payoutTransfer.count({ where: { tenantId: f.tenantId } }),
      ).toBe(0);
      expect(
        await ownerDb.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId, entryType: 'PAYOUT' },
        }),
      ).toBe(0);
      expect(
        (
          await ownerDb.payoutStatement.findUniqueOrThrow({
            where: { id: f.id },
          })
        ).status,
      ).toBe('APPROVED');
    });
    it('keeps frozen amounts immutable and worker ledger UPDATE privileges revoked', async () => {
      const f = await sent();
      const line = await ownerDb.payoutLine.findFirstOrThrow({
        where: { statementId: f.id, tenantId: f.tenantId },
      });
      await expect(
        app.withOrcaActor(
          orcaDatabaseContext(accountant, 'finance.create', {
            tenantId: f.tenantId,
          }),
          (tx) =>
            tx.payoutLine.update({
              where: { id: line.id },
              data: { includedAmountVnd: '1' },
            }),
        ),
      ).rejects.toThrow();
      expect(
        (
          await ownerDb.payoutLine.findUniqueOrThrow({ where: { id: line.id } })
        ).includedAmountVnd.toFixed(0),
      ).toBe(line.includedAmountVnd.toFixed(0));
      const [privilege] = await ownerDb.$queryRaw<
        { allowed: boolean }[]
      >`SELECT has_table_privilege('orca_worker_app','seller_ledger_entries','UPDATE') AS allowed`;
      expect(privilege?.allowed).toBe(false);
    });

    it('defers an open disputed fee, pays undisputed proceeds and carries the resolved source without rewriting it', async () => {
      const f = await sent();
      const fee = await ownerDb.payoutLine.findFirstOrThrow({
        where: { statementId: f.id, includedAmountVnd: { lt: 0 } },
      });
      const disputed = await commands.dispute(
        f.actor,
        f.id,
        fee.id,
        undefined,
        {
          operationKey: randomUUID(),
          version: 2,
          reason: 'Synthetic duplicate fee dispute',
        },
      );
      if (!disputed.disputeId) throw new Error('Expected dispute');
      await expect(
        commands.confirm(f.actor, f.id, undefined, {
          operationKey: randomUUID(),
          version: 2,
        }),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.PAYOUT_VERSION_CONFLICT' });
      await commands.confirm(f.actor, f.id, undefined, {
        operationKey: randomUUID(),
        version: 3,
      });
      clock.now.mockReturnValue(wednesday);
      await commands.approve(accountant, f.id, f.tenantId, {
        operationKey: randomUUID(),
        version: 4,
      });
      await commands.pay(accountant, f.id, f.tenantId, {
        operationKey: randomUUID(),
        version: 5,
        amountVnd: '900',
        bankReference: randomUUID(),
        evidenceKey: `tenants/${f.tenantId}/contracts/${randomUUID()}/payout-${f.id}-${randomUUID()}.pdf`,
        transferredAt: wednesday.toISOString(),
      });
      expect(
        (await ownerDb.payoutLine.findUniqueOrThrow({ where: { id: fee.id } }))
          .lineStatus,
      ).toBe('DEFERRED');
      await commands.resolve(accountant, f.id, disputed.disputeId, f.tenantId, {
        operationKey: randomUUID(),
        version: 6,
        adjustmentVnd: '100',
        reason: 'Evidenced fee correction accepted',
      });
      expect(
        (
          await ownerDb.payoutLine.findUniqueOrThrow({ where: { id: fee.id } })
        ).includedAmountVnd.toFixed(0),
      ).toBe('-100');
      clock.now.mockReturnValue(new Date('2026-11-08T23:00:00Z'));
      const next = await weekly.generate(f.tenantId);
      const carried = await ownerDb.payoutLine.findMany({
        where: { statementId: next?.statementId, tenantId: f.tenantId },
      });
      expect(carried).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ledgerEntryId: fee.ledgerEntryId,
            carryForwardFromLineId: fee.id,
          }),
        ]),
      );
      expect(
        await ownerDb.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId, sourceType: 'PAYOUT_DISPUTE' },
        }),
      ).toBe(1);
    });
    it('reserves disputed COD while paying the eligible undisputed remainder', async () => {
      const f = await fixture();
      for (const [entryType, amount] of [
        ['COD_CREDIT', '100'],
        ['FEE', '-800'],
      ] as const) {
        await ownerDb.sellerLedgerEntry.create({
          data: {
            tenantId: f.tenantId,
            accountKind: 'OPERATING',
            entryType,
            signedAmountVnd: amount,
            sourceType: 'SYNTHETIC_HISTORICAL_SOURCE',
            sourceId: randomUUID(),
            componentKey: 'MIXED',
            evidenceRef: 'synthetic historical source',
            effectiveAt: new Date('2026-10-30'),
            postedAt: new Date('2026-10-30'),
          },
        });
      }
      const generated = await weekly.generate(f.tenantId);
      const id = generated?.statementId ?? '';

      const disputedLine = await ownerDb.payoutLine.findFirstOrThrow({
        where: { statementId: id, includedAmountVnd: '100' },
      });
      await commands.dispute(f.actor, id, disputedLine.id, undefined, {
        operationKey: randomUUID(),
        version: 2,
        reason: 'Investigate this COD source',
      });
      expect(
        await new PayoutQueryService(app).detail(f.actor, id),
      ).toMatchObject({
        version: 3,
        eligibleAmountVnd: '200',
        review: {
          openDisputeCount: 1,
          disputedCreditsVnd: '100',
          disputedDebitsVnd: '0',
        },
        transfer: null,
      });
      await expect(
        app.withOrcaActor(
          orcaDatabaseContext(f.actor, 'payout_review.create'),
          (tx) =>
            tx.payoutStatement.update({
              where: { id },
              data: { version: { increment: 1 }, approvedAmountVnd: '100' },
            }),
        ),
      ).rejects.toThrow();
      await expect(
        app.withOrcaActor(
          orcaDatabaseContext(f.actor, 'payout_review.create'),
          (tx) =>
            tx.payoutStatement.update({
              where: { id },
              data: { version: { increment: 1 }, eligibleAmountVnd: '999' },
            }),
        ),
      ).rejects.toThrow();
      expect(
        (await ownerDb.payoutStatement.findUniqueOrThrow({ where: { id } }))
          .version,
      ).toBe(3);
      clock.now.mockReturnValue(wednesday);
      await weekly.review(f.tenantId);
      const lines = await ownerDb.payoutLine.findMany({
        where: { statementId: id },
      });
      expect(lines.find((l) => l.id === disputedLine.id)?.lineStatus).toBe(
        'DEFERRED',
      );
      expect(
        lines
          .filter((l) => l.id !== disputedLine.id)
          .every((l) => l.lineStatus === 'CONFIRMED'),
      ).toBe(true);
      await commands.approve(accountant, id, f.tenantId, {
        operationKey: randomUUID(),
        version: 4,
      });
      const approved = await ownerDb.payoutStatement.findUniqueOrThrow({
        where: { id },
      });
      expect(approved.approvedAmountVnd?.toFixed(0)).toBe('100');
      const command = {
        operationKey: randomUUID(),
        version: 5,
        amountVnd: '100',
        bankReference: randomUUID(),
        evidenceKey: `tenants/${f.tenantId}/contracts/${randomUUID()}/payout-${id}-${randomUUID()}.pdf`,
        transferredAt: wednesday.toISOString(),
      };
      const results = await Promise.all([
        commands.pay(accountant, id, f.tenantId, command),
        commands.pay(accountant, id, f.tenantId, command),
      ]);
      expect(results[0]).toEqual(results[1]);
      expect(
        await ownerDb.payoutTransfer.count({ where: { statementId: id } }),
      ).toBe(1);
      const before = await ownerDb.payoutStatement.findUniqueOrThrow({
        where: { id },
      });
      await expect(
        app.withOrcaActor(
          orcaDatabaseContext(accountant, 'finance.create', {
            tenantId: f.tenantId,
          }),
          (tx) =>
            tx.payoutStatement.update({
              where: { id },
              data: { eligibleAmountVnd: '999' },
            }),
        ),
      ).rejects.toThrow();
      await expect(
        app.withOrcaActor(
          orcaDatabaseContext(accountant, 'finance.create', {
            tenantId: f.tenantId,
          }),
          (tx) => tx.payoutLine.delete({ where: { id: disputedLine.id } }),
        ),
      ).rejects.toThrow();
      expect(
        await ownerDb.payoutStatement.findUniqueOrThrow({ where: { id } }),
      ).toEqual(before);
    });
    it('cannot spend an earlier unresolved credit on a later statement, and releases it only after evidenced resolution', async () => {
      const f = await sent();
      const credit = await ownerDb.payoutLine.findFirstOrThrow({
        where: { statementId: f.id, includedAmountVnd: { gt: 0 } },
      });
      const disputed = await commands.dispute(
        f.actor,
        f.id,
        credit.id,
        undefined,
        {
          operationKey: randomUUID(),
          version: 2,
          reason: 'Verify this remittance before release',
        },
      );
      clock.now.mockReturnValue(wednesday);
      await weekly.review(f.tenantId);
      await commands.approve(accountant, f.id, f.tenantId, {
        operationKey: randomUUID(),
        version: 4,
      });
      for (const [entryType, amount] of [
        ['COD_CREDIT', '1000'],
        ['FEE', '-900'],
      ] as const) {
        await ownerDb.sellerLedgerEntry.create({
          data: {
            tenantId: f.tenantId,
            accountKind: 'OPERATING',
            entryType,
            signedAmountVnd: amount,
            sourceType: 'SYNTHETIC_HISTORICAL_SOURCE',
            sourceId: randomUUID(),
            componentKey: 'NEXT_PERIOD',
            evidenceRef: 'synthetic source',
            effectiveAt: new Date('2026-11-06'),
            postedAt: new Date('2026-11-06'),
          },
        });
      }
      clock.now.mockReturnValue(new Date('2026-11-08T23:00:00Z'));
      const next = await weekly.generate(f.tenantId);
      const id = next?.statementId ?? '';

      await commands.confirm(f.actor, id, undefined, {
        operationKey: randomUUID(),
        version: 2,
      });
      clock.now.mockReturnValue(new Date('2026-11-11T02:00:00Z'));
      await commands.approve(accountant, id, f.tenantId, {
        operationKey: randomUUID(),
        version: 3,
      });
      const closed = await ownerDb.payoutStatement.findUniqueOrThrow({
        where: { id },
      });
      expect(closed.status).toBe('CLOSED');
      expect(closed.approvedAmountVnd?.toFixed(0)).toBe('0');
      expect(
        await ownerDb.payoutTransfer.count({ where: { tenantId: f.tenantId } }),
      ).toBe(0);
      clock.now.mockReturnValue(new Date('2026-11-12T02:00:00Z'));
      await commands.resolve(
        accountant,
        f.id,
        disputed.disputeId ?? '',
        f.tenantId,
        {
          operationKey: randomUUID(),
          version: 5,
          adjustmentVnd: '-100',
          reason: 'Evidenced correction releases remaining COD',
        },
      );
      clock.now.mockReturnValue(new Date('2026-11-15T23:00:00Z'));
      const released = await weekly.generate(f.tenantId);
      const releasedId = released?.statementId ?? '';

      await commands.confirm(f.actor, releasedId, undefined, {
        operationKey: randomUUID(),
        version: 2,
      });
      clock.now.mockReturnValue(new Date('2026-11-18T02:00:00Z'));
      await commands.approve(accountant, releasedId, f.tenantId, {
        operationKey: randomUUID(),
        version: 3,
      });
      expect(
        (
          await ownerDb.payoutStatement.findUniqueOrThrow({
            where: { id: releasedId },
          })
        ).approvedAmountVnd?.toFixed(0),
      ).toBe('900');
    });
    it('carries a resolved source with its correction only after the resolution cutoff', async () => {
      const f = await sent();
      const credit = await ownerDb.payoutLine.findFirstOrThrow({
        where: { statementId: f.id, includedAmountVnd: { gt: 0 } },
      });
      const dispute = await commands.dispute(
        f.actor,
        f.id,
        credit.id,
        undefined,
        {
          operationKey: randomUUID(),
          version: 2,
          reason: 'Investigate disputed remittance',
        },
      );
      clock.now.mockReturnValue(wednesday);
      await weekly.review(f.tenantId);
      await commands.approve(accountant, f.id, f.tenantId, {
        operationKey: randomUUID(),
        version: 4,
      });
      expect(
        (
          await ownerDb.payoutStatement.findUniqueOrThrow({
            where: { id: f.id },
          })
        ).status,
      ).toBe('CLOSED');
      clock.now.mockReturnValue(new Date('2026-11-09T02:00:00Z'));
      await commands.resolve(
        accountant,
        f.id,
        dispute.disputeId ?? '',
        f.tenantId,
        {
          operationKey: randomUUID(),
          version: 5,
          adjustmentVnd: '-100',
          reason: 'Verified COD correction after cutoff',
        },
      );
      const current = await weekly.generate(f.tenantId);
      expect(
        await ownerDb.payoutLine.count({
          where: {
            statementId: current?.statementId,
            ledgerEntryId: credit.ledgerEntryId,
          },
        }),
      ).toBe(0);
      clock.now.mockReturnValue(new Date('2026-11-15T23:00:00Z'));
      const next = await weekly.generate(f.tenantId);
      const carried = await ownerDb.payoutLine.findMany({
        where: { statementId: next?.statementId },
        include: { orcaLedgerEntry: true },
      });
      expect(carried).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ledgerEntryId: credit.ledgerEntryId,
            carryForwardFromLineId: credit.id,
          }),
          expect.objectContaining({
            includedAmountVnd: expect.anything(),
            orcaLedgerEntry: expect.objectContaining({
              sourceType: 'PAYOUT_DISPUTE',
              signedAmountVnd: expect.anything(),
            }),
          }),
        ]),
      );
      expect(
        carried
          .find((l) => l.orcaLedgerEntry.sourceType === 'PAYOUT_DISPUTE')
          ?.includedAmountVnd.toFixed(0),
      ).toBe('-100');
    });
    it('auto-confirms only sent statements after the deadline and closes unsent drafts without money', async () => {
      const sentStatement = await sent(),
        draft = await fixture();
      // Legacy/revision draft: generation now always sends, but old unsent drafts still expire safely.
      const generated = await ownerDb.payoutStatement.create({
        data: {
          tenantId: draft.tenantId,
          periodStart: new Date('2026-10-26'),
          periodEnd: new Date('2026-11-02'),
          revision: 1,
          status: 'DRAFT',
          cutoffAt: monday,
          reviewDeadlineAt: new Date('2026-11-03T17:00:00Z'),
          eligibleAmountVnd: '900',
          openingBalanceVnd: '0',
          closingBalanceVnd: '900',
        },
      });
      clock.now.mockReturnValue(wednesday);
      expect(await weekly.review(sentStatement.tenantId)).toEqual({
        reviewed: 1,
      });
      expect(await weekly.review(draft.tenantId)).toEqual({ reviewed: 1 });
      expect(await weekly.review(draft.tenantId)).toEqual({ reviewed: 0 });
      expect(
        (
          await ownerDb.payoutStatement.findUniqueOrThrow({
            where: { id: sentStatement.id },
          })
        ).status,
      ).toBe('AUTO_CONFIRMED');
      expect(
        (
          await ownerDb.payoutStatement.findUniqueOrThrow({
            where: { id: generated.id },
          })
        ).status,
      ).toBe('CLOSED');
      expect(
        await ownerDb.payoutTransfer.count({
          where: { tenantId: { in: [draft.tenantId, sentStatement.tenantId] } },
        }),
      ).toBe(0);
    });
    async function closeoutFixture() {
      const f = await fixture();
      const adminId = '00000300-0000-0000-0000-000000000001';
      const parent = await ownerDb.subscriptionPlan.create({
        data: {
          code: f.tenantId,
          name: 'Synthetic closeout plan',
          orderQuota: 0,
          apiCallQuota: 0,
        },
      });
      const plan = await ownerDb.servicePlanVersion.create({
        data: {
          planId: parent.id,
          versionNo: 1,
          monthlyFeeVnd: '0',
          salesOrderAllowance: 0,
          storageAllowanceM3: '0',
          warehouseAllowance: 1,
          includedServices: {},
          effectiveFrom: new Date('2026-01-01'),
          publishedByPlatformUserId: adminId,
        },
      });
      const tariff = await ownerDb.serviceTariffVersion.create({
        data: {
          code: f.tenantId,
          versionNo: 1,
          effectiveFrom: new Date('2026-01-01'),
          status: 'DRAFT',
          publishedByPlatformUserId: adminId,
        },
      });
      const freight = await ownerDb.sellerFreightTariffVersion.create({
        data: {
          code: f.tenantId,
          versionNo: 1,
          effectiveFrom: new Date('2026-01-01'),
          status: 'PUBLISHED',
          referenceBasis: {},
        },
      });
      const contract = await ownerDb.sellerContract.create({
        data: {
          tenantId: f.tenantId,
          contractKind: 'CUSTOM',
          agreementVersionRef: 'SYNTHETIC-CLOSEOUT',
          planVersionId: plan.id,
          serviceTariffVersionId: tariff.id,
          freightTariffVersionId: freight.id,
          status: 'TERMINATING',
          confirmedByPlatformUserId: adminId,
          confirmedAt: new Date('2026-09-01'),
          signedEvidenceKey: 'synthetic-contract',
          effectiveFrom: new Date('2026-09-01'),
          depositRequiredVnd: '0',
          creditLimitVnd: '5000000',
          claimCapVnd: '1000',
          closureRequestedAt: new Date('2026-10-01'),
        },
      });
      await ownerDb.tenant.update({
        where: { id: f.tenantId },
        data: { currentContractId: contract.id, serviceStatus: 'SUSPENDED' },
      });
      // Historical fixtures establish an outstanding 100 fee and a separate 300 deposit.
      await ownerDb.sellerLedgerEntry.createMany({
        data: [
          {
            tenantId: f.tenantId,
            accountKind: 'OPERATING',
            entryType: 'FEE',
            signedAmountVnd: '-1000',
            evidenceRef: 'synthetic historical fixture',
            sourceType: 'SYNTHETIC_HISTORY',
            sourceId: randomUUID(),
            componentKey: 'FEE',
            effectiveAt: new Date('2026-10-30'),
            postedAt: new Date('2026-10-30'),
          },
          {
            tenantId: f.tenantId,
            accountKind: 'DEPOSIT',
            entryType: 'PAYMENT',
            signedAmountVnd: '300',
            evidenceRef: 'synthetic historical fixture',
            sourceType: 'SYNTHETIC_HISTORY',
            sourceId: randomUUID(),
            componentKey: 'DEPOSIT',
            effectiveAt: new Date('2026-10-30'),
            postedAt: new Date('2026-10-30'),
          },
        ],
      });
      const obligation = await ownerDb.paymentObligation.create({
        data: {
          tenantId: f.tenantId,
          contractId: contract.id,
          purpose: 'CLOSEOUT',
          periodKey: 'FINAL',
          amountDueVnd: '100',
          dueOn: new Date('2026-10-31'),
          status: 'OPEN',
          sourceReference: randomUUID(),
        },
      });
      const payload = {
        operationKey: randomUUID(),
        contractId: contract.id,
        expectedVersion: 1,
        amountVnd: '100',
        reason: 'Accountant approved deposit offset',
        evidenceKey: `tenants/${f.tenantId}/contracts/${contract.id}/closeout-${randomUUID()}.pdf`,
      };
      return { ...f, contract, obligation, payload };
    }
    it('settles debt with paired deposit offsets, then refunds the exact remainder and allows Admin closure', async () => {
      const f = await closeoutFixture();
      const offset = await closeout.offset(accountant, f.tenantId, f.payload);
      expect(offset).toMatchObject({
        operatingBalanceVnd: '0',
        depositBalanceVnd: '200',
      });
      expect(await closeout.offset(accountant, f.tenantId, f.payload)).toEqual(
        offset,
      );
      expect(
        (
          await ownerDb.paymentObligation.findUniqueOrThrow({
            where: { id: f.obligation.id },
          })
        ).status,
      ).toBe('SATISFIED');
      expect(
        await ownerDb.ledgerObligationOffset.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(1);
      expect(await closeout.summary(f.actor)).toMatchObject({
        isTerminating: true,
        refundableVnd: '200',
        blockers: [],
      });
      const refund = {
        ...f.payload,
        operationKey: randomUUID(),
        amountVnd: '200',
        bankReference: randomUUID(),
        transferredAt: monday.toISOString(),
      };
      const result = await closeout.refund(accountant, f.tenantId, refund);
      expect(await closeout.refund(accountant, f.tenantId, refund)).toEqual(
        result,
      );
      expect(result.status).toBe('REFUNDED');
      const admin = {
        ...accountant,
        userId: '00000300-0000-0000-0000-000000000001',
        roles: ['ORCA_ADMIN'] as AuthPrincipal['roles'],
      };
      const lifecycle = new CommercialLifecycleService(app, {
        now: () => monday,
      });
      const finalCommand = {
        expectedVersion: 1,
        reason: 'Final evidence and zero balances verified',
      };
      const finalized = await lifecycle.finalizeClosure(
        admin,
        f.tenantId,
        finalCommand,
      );
      expect(finalized).toMatchObject({ status: 'TERMINATED' });
      expect(
        await lifecycle.finalizeClosure(admin, f.tenantId, finalCommand),
      ).toEqual(finalized);
      expect(
        await ownerDb.outboxEvent.count({
          where: { tenantId: f.tenantId, type: 'commercial.contract_closed' },
        }),
      ).toBe(1);
      expect(
        (await ownerDb.tenant.findUniqueOrThrow({ where: { id: f.tenantId } }))
          .serviceStatus,
      ).toBe('CLOSED');
    });

    it('blocks final refunds while an immutable correction still lacks its invoice line', async () => {
      const f = await closeoutFixture();
      await closeout.offset(accountant, f.tenantId, f.payload);
      await ownerDb.sellerLedgerEntry.create({
        data: {
          tenantId: f.tenantId,
          accountKind: 'OPERATING',
          entryType: 'ADJUST',
          signedAmountVnd: '10',
          sourceType: 'SYNTHETIC_APPROVED_CORRECTION',
          sourceId: randomUUID(),
          componentKey: 'CORRECTION',
          effectiveAt: monday,
          postedAt: monday,
          evidenceRef: 'synthetic approved correction',
        },
      });
      expect(await closeout.summary(f.actor)).toMatchObject({
        refundableVnd: '0',
        blockers: ['PENDING_FINANCE'],
      });
      await expect(
        closeout.refund(accountant, f.tenantId, {
          ...f.payload,
          operationKey: randomUUID(),
          amountVnd: '210',
          bankReference: randomUUID(),
          transferredAt: monday.toISOString(),
        }),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.CLOSURE_SETTLEMENT_REMAINS',
      });
      expect(
        await ownerDb.payoutTransfer.count({ where: { tenantId: f.tenantId } }),
      ).toBe(0);
    });
    it('rejects over-offset and unauthorized cross-seller closeout without any financial effects', async () => {
      const f = await closeoutFixture(),
        foreign = await fixture();
      await expect(
        closeout.offset(accountant, f.tenantId, {
          ...f.payload,
          amountVnd: '101',
        }),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.CLOSEOUT_OFFSET_EXCEEDED' });
      await expect(
        closeout.summary(foreign.actor, f.tenantId),
      ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
      expect(
        await ownerDb.payoutOperation.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(0);
      expect(
        await ownerDb.ledgerObligationOffset.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(0);
      expect(
        await ownerDb.payoutTransfer.count({ where: { tenantId: f.tenantId } }),
      ).toBe(0);
    });

    it('credits only a verified payment source once under the source-bound worker and never treats it as withdrawable weekly proceeds', async () => {
      const f = await fixture();
      const source = await ownerDb.paymentTransaction.create({
        data: {
          tenantId: f.tenantId,
          provider: 'BANK',
          environment: 'SANDBOX',
          merchantRef: 'SYNTHETIC-TEST',
          internalReference: randomUUID(),
          amountVnd: '200',
          currency: 'VND',
          status: 'VERIFIED',
          verifiedAt: new Date('2026-10-30'),
          verifiedByPlatformUserId: accountant.userId,
          bankReference: randomUUID(),
          evidenceKey: 'synthetic-bank-evidence',
        },
      });
      const ledger = new LedgerFacade(worker, { now: () => new Date() }),
        payload = {
          tenantId: f.tenantId,
          sourceType: 'PAYMENT_TRANSACTION' as const,
          sourceId: source.id,
        };
      const first = await ledger.credit(payload);
      expect(first.isReplay).toBe(false);
      expect(await ledger.credit(payload)).toMatchObject({
        entryIds: first.entryIds,
        isReplay: true,
      });
      expect(
        await ownerDb.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId, sourceId: source.id },
        }),
      ).toBe(1);
      const foreign = await fixture();
      await expect(
        ledger.credit({ ...payload, tenantId: foreign.tenantId }),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.LEDGER_SOURCE_UNVERIFIED' });
      const unverified = await ownerDb.paymentTransaction.create({
        data: {
          tenantId: f.tenantId,
          provider: 'BANK',
          environment: 'SANDBOX',
          merchantRef: 'SYNTHETIC-TEST',
          internalReference: randomUUID(),
          amountVnd: '200',
          currency: 'VND',
          status: 'PENDING',
        },
      });
      await expect(
        ledger.credit({ ...payload, sourceId: unverified.id }),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.LEDGER_SOURCE_UNVERIFIED' });
      expect(
        await ownerDb.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId, sourceId: unverified.id },
        }),
      ).toBe(0);
    });

    it('rechecks the real FIFO debt gate after a verified credit without allowing foreign seller access', async () => {
      const f = await fixture();
      // Historical activation is outside this suite; runtime debt assertions use normal app RLS.
      await ownerDb.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.tenant.update({
          where: { id: f.tenantId },
          data: { serviceStatus: 'ACTIVE' },
        });
      });
      const check = () =>
        app.withOrcaActor(
          orcaDatabaseContext(f.actor, 'orders.create'),
          async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'seller-finance:' + f.tenantId},0))`;
            return tx.$queryRaw<
              { allowed: boolean }[]
            >`SELECT orca_order_debt_allowed(${f.tenantId}::uuid) AS allowed`;
          },
        );
      const old = new Date(Date.now() - 9 * 24 * 60 * 60 * 1000);
      await ownerDb.sellerLedgerEntry.create({
        data: {
          tenantId: f.tenantId,
          accountKind: 'OPERATING',
          entryType: 'FEE',
          signedAmountVnd: '-5001000',
          sourceType: 'SYNTHETIC_HISTORY',
          sourceId: randomUUID(),
          componentKey: 'FEE',
          effectiveAt: old,
          postedAt: old,
          evidenceRef: 'synthetic debt',
        },
      });
      expect((await check())[0]?.allowed).toBe(false);
      const source = await ownerDb.paymentTransaction.create({
        data: {
          tenantId: f.tenantId,
          provider: 'BANK',
          environment: 'SANDBOX',
          merchantRef: 'SYNTHETIC-TEST',
          internalReference: randomUUID(),
          amountVnd: '5001000',
          currency: 'VND',
          status: 'VERIFIED',
          verifiedAt: new Date(),
          verifiedByPlatformUserId: accountant.userId,
          bankReference: randomUUID(),
          evidenceKey: 'synthetic verified receipt',
        },
      });
      await new LedgerFacade(worker, { now: () => new Date() }).credit({
        tenantId: f.tenantId,
        sourceType: 'PAYMENT_TRANSACTION',
        sourceId: source.id,
      });
      expect((await check())[0]?.allowed).toBe(true);
      const foreign = await fixture();
      const denied = await app.withOrcaActor(
        orcaDatabaseContext(foreign.actor, 'orders.create'),
        (tx) =>
          tx.$queryRaw<
            { allowed: boolean }[]
          >`SELECT orca_order_debt_allowed(${f.tenantId}::uuid) AS allowed`,
      );
      expect(denied[0]?.allowed).toBe(false);
    });
    it('serializes duplicate generation to one frozen seller period', async () => {
      const f = await fixture();
      const results = await Promise.all([
        weekly.generate(f.tenantId),
        weekly.generate(f.tenantId),
      ]);
      expect(new Set(results.map((row) => row?.statementId)).size).toBe(1);
      expect(results.filter((row) => row?.isReplay)).toHaveLength(1);
      expect(
        await ownerDb.payoutStatement.count({
          where: { tenantId: f.tenantId },
        }),
      ).toBe(1);
    });
  },
);
