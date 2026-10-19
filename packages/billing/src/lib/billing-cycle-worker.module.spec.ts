import { getQueueToken } from '@nestjs/bullmq';
import { Test } from '@nestjs/testing';

import {
  BillingSellerDiscovery,
  INVOICE_BILLING_QUEUE,
  InvoiceBillingProcessor,
} from './billing-cycle-worker.module';
import { MonthlyInvoiceService } from './services/monthly-invoice.service';

describe('InvoiceBillingProcessor', () => {
  async function fixture() {
    const monthly = {
      subscribe: jest.fn(async () => 'subscription'),
      close: jest.fn(),
    };
    const discovery = { enqueue: jest.fn(async () => 2) };
    const module = await Test.createTestingModule({
      providers: [
        InvoiceBillingProcessor,
        { provide: getQueueToken(INVOICE_BILLING_QUEUE), useValue: {} },
        { provide: BillingSellerDiscovery, useValue: discovery },
        { provide: MonthlyInvoiceService, useValue: monthly },
      ],
    }).compile();
    return {
      module,
      monthly,
      discovery,
      processor: module.get(InvoiceBillingProcessor),
    };
  }

  it('creates only the scheduled subscription and leaves SERVICE closure to the Accountant', async () => {
    const f = await fixture();
    try {
      const tenantId = '00000001-0000-4000-8000-000000000001';
      expect(
        await f.processor.process({ name: 'seller', data: { tenantId } }),
      ).toEqual({ subscription: 'subscription' });
      expect(f.monthly.subscribe).toHaveBeenCalledWith(tenantId);
      expect(f.monthly.close).not.toHaveBeenCalled();
    } finally {
      await f.module.close();
    }
  });

  it('queues seller work without issuing or closing documents in the sweep', async () => {
    const f = await fixture();
    try {
      expect(await f.processor.process({ name: 'sweep', data: {} })).toEqual({
        queued: 2,
      });
      expect(f.monthly.subscribe).not.toHaveBeenCalled();
      expect(f.monthly.close).not.toHaveBeenCalled();
    } finally {
      await f.module.close();
    }
  });

  it('rejects an invalid seller job before any financial operation', async () => {
    const f = await fixture();
    try {
      await expect(
        f.processor.process({ name: 'seller', data: { tenantId: 'invalid' } }),
      ).rejects.toThrow('COMMERCIAL.BILLING_JOB_INVALID');
      expect(f.monthly.subscribe).not.toHaveBeenCalled();
      expect(f.monthly.close).not.toHaveBeenCalled();
    } finally {
      await f.module.close();
    }
  });
});
