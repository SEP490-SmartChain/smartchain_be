import { PrismaService } from '@orca/db';
import type { Shipment } from '@prisma/client';

import {
  DispatchRepository,
  type DispatchJobData,
  type DispatchLease,
} from './dispatch.repository';
import type { DispatchSnapshot } from '../domain/dispatch-snapshot';

const tenantId = '10127000-0000-4000-8000-000000000001';
const packageId = '10127000-0000-4000-8000-000000000002';
const job: DispatchJobData = { tenantId, packageId };
function fixture(rejectPosting = false) {
  const calls: string[] = [];
  const tx = {
    $queryRaw: jest.fn(async (parts: TemplateStringsArray) => {
      const sql = parts.join('?');
      if (sql.includes('orca_dispatch_post_freight')) {
        calls.push('post-freight');
        if (rejectPosting) throw new Error('test-only posting failure');
        return [
          {
            billable_event_id: packageId,
            ledger_entry_id: tenantId,
            amount_vnd: '35000',
            posted: true,
          },
        ];
      }
      return [{ ready: true }];
    }),
    shipment: {
      findFirst: jest.fn(async () => ({
        id: packageId,
        tenantId,
        fulfillmentOrderId: packageId,
        trackingNumber: null,
        ratingSnapshot: {},
      })),
      update: jest.fn(async () => {
        calls.push('confirm-booking');
      }),
    },
    fulfillmentOrder: { update: jest.fn(async () => undefined) },
    dispatchAttempt: { updateMany: jest.fn(async () => undefined) },
    billableEvent: {
      createMany: jest.fn(async () => {
        calls.push('record-source');
      }),
    },
  };
  const transaction = jest.fn(
    async (_context, action: (client: typeof tx) => Promise<unknown>) =>
      action(tx),
  );
  const repository = new DispatchRepository({
    withOrcaContext: transaction,
  } as unknown as PrismaService);
  const lease: DispatchLease = {
    token: packageId,
    recover: false,
    shipment: {
      id: packageId,
      tenantId,
      fulfillmentOrderId: packageId,
    } as unknown as Shipment,
    snapshot: {
      sellerFeeVnd: '35000',
      freightTariffId: packageId,
    } as unknown as DispatchSnapshot,
  };
  return { repository, tx, lease, transaction, calls };
}

describe('DispatchRepository freight ledger coupling', () => {
  it('posts the frozen freight source in the booking confirmation transaction', async () => {
    const f = fixture();

    await f.repository.confirm(job, f.lease, 'QA-TRACKING');

    expect(f.transaction).toHaveBeenCalledTimes(1);
    expect(f.transaction.mock.calls[0]?.[0]).toMatchObject({
      actorScope: 'SYSTEM',
      tenantId,
      jobId: packageId,
      systemJob: 'dispatch_booking',
      action: 'shipment.update',
    });
    expect(f.calls).toEqual([
      'confirm-booking',
      'record-source',
      'post-freight',
    ]);
    expect(f.tx.billableEvent.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ amountVnd: '35000', refId: packageId }),
        skipDuplicates: true,
      }),
    );
  });

  it('bills the frozen API quote and keeps a different carrier booking fee only as attempt evidence', async () => {
    const f = fixture();
    f.lease = {
      ...f.lease,
      snapshot: { ...f.lease.snapshot, version: 2 } as DispatchSnapshot,
    };

    await f.repository.confirm(job, f.lease, 'QA-TRACKING', undefined, '41000');

    // Frozen dispatch evidence is immutable in the database, so only booking state changes.
    expect(f.tx.shipment.update).toHaveBeenCalledWith({
      where: { id: packageId },
      data: {
        bookingState: 'CONFIRMED',
        trackingNumber: 'QA-TRACKING',
        status: 'LABEL_CREATED',
        failureCode: null,
      },
    });
    expect(f.tx.billableEvent.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          amountVnd: '35000',
          unitPriceVnd: '35000',
          calculationSnapshot: {},
        }),
      }),
    );
    expect(f.tx.dispatchAttempt.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lookupEvidence: expect.objectContaining({
            bookingFee: {
              kind: 'BOOKING_FEE',
              chargedFeeVnd: '41000',
              frozenFeeVnd: '35000',
              source: 'CARRIER_CREATE_OR_LOOKUP',
            },
          }),
        }),
      }),
    );
  });

  it('propagates a failed posting so the caller cannot commit a partial confirmation', async () => {
    const f = fixture(true);

    await expect(
      f.repository.confirm(job, f.lease, 'QA-TRACKING'),
    ).rejects.toThrow('test-only posting failure');

    expect(f.calls).toEqual([
      'confirm-booking',
      'record-source',
      'post-freight',
    ]);
  });

  it('repairs only the ledger through the same scoped helper without rebooking or regressing handover', async () => {
    const f = fixture();
    const repair = (
      f.repository as unknown as {
        postFreight?: (input: DispatchJobData) => Promise<void>;
      }
    ).postFreight;
    expect(typeof repair).toBe('function');

    await repair?.call(f.repository, job);

    expect(f.calls).toEqual(['post-freight']);
    expect(f.tx.shipment.update).not.toHaveBeenCalled();
    expect(f.tx.fulfillmentOrder.update).not.toHaveBeenCalled();
    expect(f.tx.billableEvent.createMany).not.toHaveBeenCalled();
    expect(f.transaction.mock.calls[0]?.[0]).toMatchObject({
      tenantId,
      jobId: packageId,
      systemJob: 'dispatch_booking',
      action: 'shipment.update',
    });
  });
});
