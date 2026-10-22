import 'reflect-metadata';
import type { Prisma } from '@prisma/client';

import { PrismaService, type OrcaRlsAction } from '@orca/db';
import { ApplicationError } from '@orca/shared';

import { ReceiptBillingProducerService } from './receipt-billing-producer.service';

describe('SS-1073 bounded billing source recovery', () => {
  const id = '10730000-0000-4000-8000-000000000001',
    tenantId = '10730000-0000-4000-8000-000000000002';
  const findMany = jest.fn(),
    updateMany = jest.fn();
  const tx = {
    outboxEvent: { findMany, updateMany },
  } as unknown as Prisma.TransactionClient;
  const run = jest.fn(
    async <T>(
      _job: string,
      _action: OrcaRlsAction,
      operation: (client: Prisma.TransactionClient) => Promise<T>,
      _options?: { jobId?: string; tenantId?: string },
    ): Promise<T> => operation(tx),
  );
  let producer: ReceiptBillingProducerService;
  beforeEach(() => {
    jest.clearAllMocks();
    findMany.mockResolvedValue([{ id, tenantId, attempts: 0 }]);
    updateMany.mockResolvedValue({ count: 1 });
    producer = new ReceiptBillingProducerService({
      withSystemJobContext: run,
    } as unknown as PrismaService);
  });
  it('does no work when the source discovery is empty', async () => {
    findMany.mockResolvedValue([]);
    expect(await producer.processOne()).toBe(false);
    expect(updateMany).not.toHaveBeenCalled();
  });
  it('backs off transient errors under the same source identity without storing raw details', async () => {
    jest
      .spyOn(producer, 'produce')
      .mockRejectedValue(new Error('Synthetic private diagnostic'));
    const before = Date.now();
    expect(await producer.processOne()).toBe(true);
    expect(run).toHaveBeenLastCalledWith(
      'receipt_billing',
      'outbox.update',
      expect.any(Function),
      { jobId: id, tenantId },
    );
    expect(updateMany).toHaveBeenCalledWith({
      where: { id, tenantId, status: 'PENDING', attempts: 0 },
      data: {
        attempts: { increment: 1 },
        status: 'PENDING',
        availableAt: expect.any(Date),
        lastError: 'INBOUND.CARTONS_WORKER_FAILED',
      },
    });
    expect(
      updateMany.mock.calls[0]?.[0].data.availableAt.getTime(),
    ).toBeGreaterThanOrEqual(before + 5000);
    expect(JSON.stringify(updateMany.mock.calls)).not.toContain(
      'private diagnostic',
    );
  });
  it.each([false, true])(
    'stops after permanent failure or the fifth attempt (permanent=%s)',
    async (permanent) => {
      findMany.mockResolvedValue([
        { id, tenantId, attempts: permanent ? 0 : 4 },
      ]);
      jest.spyOn(producer, 'produce').mockRejectedValue(
        permanent
          ? new ApplicationError({
              category: 'CONFLICT',
              code: 'INBOUND.CARTONS_SOURCE_UNAVAILABLE',
              message: 'Operator review required',
            })
          : new Error('Synthetic timeout'),
      );
      await producer.processOne();
      expect(updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'FAILED',
            attempts: { increment: 1 },
          }),
        }),
      );
    },
  );
});
