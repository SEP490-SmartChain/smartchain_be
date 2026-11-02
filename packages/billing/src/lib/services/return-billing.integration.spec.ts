import 'reflect-metadata';
import { PrismaClient } from '@prisma/client';
import { PrismaService } from '@orca/db';
import { BillingFacade } from './billing-facade.service';

// The dedicated --returns runner first commits real inventory/QC fixtures, then posts their intents here.
const enabled =
  process.env['RETURNS_BILLING_ACCEPTANCE'] === '1' &&
  process.env['ORCA_DISPOSABLE_DB'] === '1';
(enabled ? describe : describe.skip)(
  'Return physical completion to real seller ledger',
  () => {
    let owner: PrismaClient, worker: PrismaService;
    beforeAll(() => {
      for (const key of ['BILLING_TEST_OWNER_URL', 'BILLING_TEST_WORKER_URL']) {
        const url = new URL(process.env[key] ?? '');
        if (url.hostname !== '127.0.0.1' || !url.pathname.endsWith('_test'))
          throw new Error('Dedicated disposable database required.');
      }
      owner = new PrismaClient({
        datasources: { db: { url: process.env['BILLING_TEST_OWNER_URL'] } },
      });
      worker = new PrismaService({
        datasources: { db: { url: process.env['BILLING_TEST_WORKER_URL'] } },
      });
    });
    afterAll(async () => {
      await worker?.$disconnect();
      await owner?.$disconnect();
    });
    it('posts one exact RETURN_HANDLING debit from a committed physical return under concurrent redelivery', async () => {
      const source = await owner.outboxEvent.findFirstOrThrow({
        where: {
          type: 'billing.service_requested',
          aggregateType: 'service_usage',
          payload: { path: ['refType'], equals: 'RETURN_ORDER' },
        },
        orderBy: { id: 'asc' },
      });
      if (!source.tenantId)
        throw new Error('Seller-scoped committed source required.');
      const r = await owner.returnOrder.findUniqueOrThrow({
        where: { id: source.aggregateId },
      });
      expect(r.status).toBe('COMPLETED');
      const billing = new BillingFacade(worker),
        input = {
          tenantId: source.tenantId,
          type: 'RETURN_HANDLING' as const,
          qty: '1',
          refType: 'RETURN_ORDER',
          refId: r.id,
        },
        evidence = { sourceEventId: source.id };
      const results = await Promise.all([
        billing.record(input, evidence),
        billing.record(input, evidence),
      ]);
      expect(results.map((x) => x.amountVnd)).toEqual(['250', '250']);
      expect(results.filter((x) => x.isReplay)).toHaveLength(1);
      const events = await owner.billableEvent.findMany({
        where: {
          tenantId: source.tenantId,
          refType: 'RETURN_ORDER',
          refId: r.id,
        },
      });
      expect(events).toHaveLength(1);
      expect(events[0]?.amountVnd.toString()).toBe('250');
      const ledger = await owner.sellerLedgerEntry.findMany({
        where: {
          tenantId: source.tenantId,
          sourceType: 'BILLABLE_EVENT',
          sourceId: { in: events.map((e) => e.id) },
        },
      });
      expect(ledger).toHaveLength(1);
      expect(ledger[0]?.signedAmountVnd.toString()).toBe('-250');
    });
  },
);
