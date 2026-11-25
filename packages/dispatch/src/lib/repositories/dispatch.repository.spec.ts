import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import type { Shipment } from '@prisma/client';

import { PrismaService, type OrcaSystemRlsContext } from '@orca/db';

import type { DispatchSnapshot } from '../domain/dispatch-snapshot';
import { DispatchRepository, type DispatchLease } from './dispatch.repository';

describe('DispatchRepository.cancelStillEligible', () => {
  it('retains packing correlation when rechecking an outbound cancellation lease', async () => {
    const packingId = '00000000-0000-4000-8000-000000000001';
    const shipmentId = '00000000-0000-4000-8000-000000000002';
    // Only fields read by this repository operation are relevant to this boundary fixture.
    const shipment = {
      id: shipmentId,
      tenantId: '00000000-0000-4000-8000-000000000003',
      fulfillmentOrderId: '00000000-0000-4000-8000-000000000004',
      packingRecordId: packingId,
      returnOrderId: null,
      direction: 'OUTBOUND',
    } as Shipment;
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ ready: true }]),
      shipment: { findFirst: jest.fn().mockResolvedValue(shipment) },
    };
    const withOrcaContext = jest.fn(
      (
        _context: OrcaSystemRlsContext,
        run: (value: typeof tx) => Promise<unknown>,
      ) => run(tx),
    );
    const module = await Test.createTestingModule({
      providers: [
        DispatchRepository,
        { provide: PrismaService, useValue: { withOrcaContext } },
      ],
    }).compile();
    const repository = module.get(DispatchRepository);
    const lease: DispatchLease = {
      shipment,
      token: shipmentId,
      recover: false,
      // Cancellation eligibility does not read the frozen rating snapshot.
      snapshot: {} as DispatchSnapshot,
    };

    await expect(repository.cancelStillEligible(lease)).resolves.toBe(true);

    expect(withOrcaContext).toHaveBeenCalledWith(
      expect.objectContaining({
        systemJob: 'dispatch_booking',
        jobId: packingId,
        tenantId: shipment.tenantId,
        action: 'shipment.update',
      }),
      expect.any(Function),
    );
  });
});
