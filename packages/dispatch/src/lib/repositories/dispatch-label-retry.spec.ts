import { PrismaService } from '@orca/db';
import type { Shipment } from '@prisma/client';
import {
  DispatchRepository,
  type DispatchJobData,
  type DispatchLease,
} from './dispatch.repository';

const tenantId = '10127000-0000-4000-8000-000000000001';
const packageId = '10127000-0000-4000-8000-000000000002';
const job: DispatchJobData = { tenantId, packageId };

function fixture(labelRetryCount: number) {
  const raw = jest.fn(async (sql: TemplateStringsArray) => {
    if (/orca_dispatch_(open|resolve)_label_exception/.test(sql.join('')))
      throw new Error('Prisma cannot deserialize a void result column');
    return [{ ready: true }];
  });
  const execute = jest.fn().mockResolvedValue(1);
  const row = {
    id: packageId,
    tenantId,
    fulfillmentOrderId: packageId,
    bookingState: 'CONFIRMED',
    labelUrl: null,
    labelRetryCount,
    packingRecordId: packageId,
    warehouseId: packageId,
    leaseToken: packageId,
  } as unknown as Shipment;
  const tx = {
    $queryRaw: raw,
    $executeRaw: execute,
    shipment: {
      findFirst: jest.fn().mockResolvedValue(row),
      update: jest.fn(),
    },
  };
  const db = {
    withOrcaContext: jest.fn(
      async (
        _context: unknown,
        work: (client: typeof tx) => Promise<unknown>,
      ) => work(tx),
    ),
  };
  const repository = new DispatchRepository(db as unknown as PrismaService);
  const lease = { token: packageId, shipment: row } as DispatchLease;
  return { repository, tx, raw, execute, lease, db };
}

describe('DispatchRepository bounded label retry', () => {
  it('persists a separate counter and opens one exception at the fifth failed label attempt', async () => {
    const f = fixture(4);
    await f.repository.deferLabel(
      job,
      f.lease,
      'DISPATCH.DEPENDENCY_FAILURE',
      30000,
    );
    expect(f.tx.shipment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: packageId },
        data: expect.objectContaining({
          labelRetryCount: { increment: 1 },
          leaseToken: null,
          leaseUntil: null,
        }),
      }),
    );
    expect(f.execute.mock.calls.at(-1)?.[0].join('')).toContain(
      'orca_dispatch_open_label_exception',
    );
    expect(f.db.withOrcaContext.mock.calls[0]?.[0]).toMatchObject({
      action: 'shipment.update',
      tenantId,
      jobId: packageId,
    });
  });

  it('does not open an exception below the retry limit', async () => {
    const f = fixture(1);
    await f.repository.deferLabel(
      job,
      f.lease,
      'DISPATCH.DEPENDENCY_FAILURE',
      4000,
    );
    expect(
      f.raw.mock.calls.some(([sql]) =>
        sql.join('').includes('orca_dispatch_open_label_exception'),
      ),
    ).toBe(false);
    expect(f.tx.shipment.update).toHaveBeenCalledTimes(1);
  });

  it('records a saved label without deserializing the void resolution function', async () => {
    const f = fixture(2);
    await f.repository.labelSaved(job, f.lease, 'shipment-labels/test.pdf');
    expect(f.tx.shipment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          labelUrl: 'shipment-labels/test.pdf',
          labelRetryCount: 0,
          failureCode: null,
        }),
      }),
    );
    expect(f.execute.mock.calls.at(-1)?.[0].join('')).toContain(
      'orca_dispatch_resolve_label_exception',
    );
  });
});
