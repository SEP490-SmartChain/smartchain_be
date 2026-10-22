import { PrismaService } from '@orca/db';
import { ApplicationError } from '@orca/shared';
import { BillingFacade } from './billing-facade.service';
import { ServiceBillingOutboxService } from './service-billing-outbox.service';
const id = '10120001-0000-4000-8000-000000000001';
function fixture() {
  const state: { present: boolean; attempts: number; payload: unknown } = {
    present: true,
    attempts: 0,
    payload: {
      type: 'PICK_PACK_ORDER',
      qty: '1',
      refType: 'SALES_ORDER',
      refId: id,
    },
  };
  const update = jest.fn(async () => ({ count: 1 })),
    record = jest
      .fn<Promise<unknown>, [unknown, unknown]>()
      .mockResolvedValue({ id });
  const tx = {
    outboxEvent: {
      findMany: jest.fn(async () =>
        state.present
          ? [
              {
                id,
                tenantId: id,
                aggregateType: 'service_usage',
                attempts: state.attempts,
                payload: state.payload,
              },
            ]
          : [],
      ),
      updateMany: update,
    },
  };
  const db = {
    withSystemJobContext: jest.fn(
      async (
        _job: unknown,
        _action: unknown,
        work: (tx: unknown) => Promise<unknown>,
      ) => work(tx),
    ),
  };
  return {
    service: new ServiceBillingOutboxService(
      db as unknown as PrismaService,
      { record } as unknown as BillingFacade,
    ),
    state,
    record,
    update,
    tx,
  };
}
describe('ServiceBillingOutboxService financial source handoff', () => {
  it('passes the durable source ID to atomic fee posting without separately acknowledging it', async () => {
    const f = fixture();
    expect(await f.service.processOne()).toBe(true);
    expect(f.record).toHaveBeenCalledWith(
      {
        tenantId: id,
        type: 'PICK_PACK_ORDER',
        qty: '1',
        refType: 'SALES_ORDER',
        refId: id,
      },
      { sourceEventId: id },
    );
    expect(f.update).not.toHaveBeenCalled();
  });
  it('does not fabricate a fee when no source is pending', async () => {
    const f = fixture();
    f.state.present = false;
    expect(await f.service.processOne()).toBe(false);
    expect(f.record).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
  });
  it.each([
    null,
    [],
    { type: 'FREEFORM_CREDIT' },
    { type: 'PICK_PACK_ORDER', qty: 1, refType: 'SALES_ORDER', refId: id },
  ])(
    'quarantines a malformed durable source without posting money (%j)',
    async (payload) => {
      const f = fixture();
      f.state.payload = payload;
      await f.service.processOne();
      expect(f.record).not.toHaveBeenCalled();
      expect(f.update).toHaveBeenCalledWith({
        where: expect.objectContaining({
          id,
          tenantId: id,
          status: 'PENDING',
          attempts: 0,
        }),
        data: expect.objectContaining({
          status: 'FAILED',
          lastError: 'COMMERCIAL.BILLING_SOURCE_MALFORMED',
          attempts: { increment: 1 },
        }),
      });
    },
  );
  it('retains a retryable pending source with compare-and-set attempt accounting', async () => {
    const f = fixture();
    f.record.mockRejectedValue(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'COMMERCIAL.BILLING_PLAN_CHANGE_PENDING',
        message: 'Apply scheduled plan',
        retryable: true,
      }),
    );
    await f.service.processOne();
    expect(f.update).toHaveBeenCalledWith({
      where: expect.objectContaining({ attempts: 0 }),
      data: expect.objectContaining({
        status: 'PENDING',
        lastError: 'COMMERCIAL.BILLING_PLAN_CHANGE_PENDING',
      }),
    });
  });
  it('stops after the fifth unsuccessful attempt without leaking database details', async () => {
    const f = fixture();
    f.state.attempts = 4;
    f.record.mockRejectedValue(new Error('private SQL marker'));
    await f.service.processOne();
    expect(f.update).toHaveBeenCalledWith({
      where: expect.objectContaining({ attempts: 4 }),
      data: expect.objectContaining({
        status: 'FAILED',
        lastError: 'COMMERCIAL.BILLING_WORKER_FAILED',
      }),
    });
    expect(JSON.stringify(f.update.mock.calls)).not.toContain(
      'private SQL marker',
    );
  });
  it('does not start a background timer inside test processes', () => {
    const f = fixture();
    const interval = jest.spyOn(global, 'setInterval');
    f.service.onApplicationBootstrap();
    f.service.onApplicationShutdown();
    expect(interval).not.toHaveBeenCalled();
    interval.mockRestore();
  });
  it('starts and stops the public worker lifecycle without leaving an active timer', async () => {
    const f = fixture(),
      env = process.env['NODE_ENV'],
      worker = process.env['JEST_WORKER_ID'];
    jest.useFakeTimers();
    try {
      process.env['NODE_ENV'] = 'development';
      delete process.env['JEST_WORKER_ID'];
      f.service.onApplicationBootstrap();
      await jest.advanceTimersByTimeAsync(5000);
      expect(f.record).toHaveBeenCalledTimes(1);
      f.service.onApplicationShutdown();
      await jest.advanceTimersByTimeAsync(10000);
      expect(f.record).toHaveBeenCalledTimes(1);
    } finally {
      f.service.onApplicationShutdown();
      if (env === undefined) delete process.env['NODE_ENV'];
      else process.env['NODE_ENV'] = env;
      if (worker === undefined) delete process.env['JEST_WORKER_ID'];
      else process.env['JEST_WORKER_ID'] = worker;
      jest.useRealTimers();
    }
  });
});
