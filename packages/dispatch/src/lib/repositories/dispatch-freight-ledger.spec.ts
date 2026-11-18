import { PrismaService } from '@orca/db';
import { Prisma, type Shipment } from '@prisma/client';

import {
  DispatchRepository,
  type DispatchJobData,
  type DispatchLease,
} from './dispatch.repository';
import type { DispatchSnapshot } from '../domain/dispatch-snapshot';

const tenantId = '10127000-0000-4000-8000-000000000001';
const packageId = '10127000-0000-4000-8000-000000000002';
const job: DispatchJobData = { tenantId, packageId };
function fixture(
  rejectPosting = false,
  shipmentRow: Readonly<Record<string, unknown>> = {},
) {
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
        ...shipmentRow,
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

  function apiPriced(lease: DispatchLease): DispatchLease {
    return {
      ...lease,
      snapshot: { ...lease.snapshot, version: 2 } as DispatchSnapshot,
    };
  }
  function billed(f: ReturnType<typeof fixture>, amountVnd: string) {
    expect(f.tx.billableEvent.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          amountVnd,
          unitPriceVnd: amountVnd,
          calculationSnapshot: {},
        }),
      }),
    );
  }

  it('bills the carrier booking fee and records it once when an API-priced waybill reports one', async () => {
    const f = fixture();

    await f.repository.confirm(
      job,
      apiPriced(f.lease),
      'QA-TRACKING',
      undefined,
      '41000',
    );

    // The prebooking quote stays frozen; only the write-once charged fee is added.
    expect(f.tx.shipment.update).toHaveBeenCalledWith({
      where: { id: packageId },
      data: {
        bookingState: 'CONFIRMED',
        trackingNumber: 'QA-TRACKING',
        status: 'LABEL_CREATED',
        failureCode: null,
        carrierChargedFeeVnd: '41000',
      },
    });
    billed(f, '41000');
    expect(f.tx.dispatchAttempt.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lookupEvidence: expect.objectContaining({
            bookingFee: {
              kind: 'BOOKING_FEE',
              chargedFeeVnd: '41000',
              quotedFeeVnd: '35000',
              billedFeeVnd: '41000',
              source: 'CARRIER_CREATE_OR_LOOKUP',
            },
          }),
        }),
      }),
    );
  });

  it('bills the frozen quote when the carrier reports no usable booking fee', async () => {
    for (const fee of [undefined, '0', 'abc']) {
      const f = fixture();

      await f.repository.confirm(
        job,
        apiPriced(f.lease),
        'QA-TRACKING',
        undefined,
        fee,
      );

      expect(f.tx.shipment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.not.objectContaining({
            carrierChargedFeeVnd: expect.anything(),
          }),
        }),
      );
      billed(f, '35000');
    }
  });

  it('keeps the frozen tariff price for a legacy tariff snapshot even if the carrier reports a fee', async () => {
    const f = fixture();

    await f.repository.confirm(job, f.lease, 'QA-TRACKING', undefined, '41000');

    billed(f, '35000');
    expect(f.tx.shipment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.not.objectContaining({
          carrierChargedFeeVnd: expect.anything(),
        }),
      }),
    );
  });

  it('never re-prices a replayed confirmation: the first recorded carrier fee stays billed', async () => {
    const f = fixture(false, {
      carrierChargedFeeVnd: new Prisma.Decimal('41000'),
    });

    await f.repository.confirm(
      job,
      apiPriced(f.lease),
      'QA-TRACKING',
      undefined,
      '52000',
    );

    billed(f, '41000');
    expect(f.tx.shipment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.not.objectContaining({
          carrierChargedFeeVnd: expect.anything(),
        }),
      }),
    );
  });

  it('does not re-price a row that is already confirmed', async () => {
    const f = fixture(false, { bookingState: 'CONFIRMED' });

    await f.repository.confirm(
      job,
      apiPriced(f.lease),
      'QA-TRACKING',
      undefined,
      '41000',
    );

    billed(f, '35000');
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
