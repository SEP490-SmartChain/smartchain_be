import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import type { Shipment } from '@prisma/client';
import type {
  CarrierRateQuoteService,
  DispatchCarrierDirectory,
} from '@orca/catalog';
import type { RatingService } from '@orca/rating';
import type { DispatchRuleReader, RuleEngine } from '@orca/rules';
import { ApplicationError, ShipmentLabelStorage } from '@orca/shared';
import { DispatchService } from './dispatch.service';
import type {
  DispatchRepository,
  DispatchLease,
} from '../repositories/dispatch.repository';
import type { RedisCarrierBreaker } from '../adapters/redis-carrier-breaker';
import type { CarrierBookingClient } from '../ports/carrier-booking.client';
import type { DispatchSnapshot } from '../domain/dispatch-snapshot';
const id = '00005000-0000-4000-8000-000000000001';
function harness(state: 'UNKNOWN' | 'CONFIRMED' | 'INTENT' = 'UNKNOWN') {
  const job = { tenantId: id, packageId: id };
  const lease: DispatchLease = {
    token: id,
    recover: state === 'UNKNOWN',
    shipment: {
      id,
      tenantId: id,
      packingRecordId: id,
      warehouseId: id,
      fulfillmentOrderId: id,
      bookingRef: `orca-${id}`,
      candidateIndex: 0,
      bookingState: state,
      trackingNumber: state === 'CONFIRMED' ? 'TEST123' : null,
      labelRetryCount: 0,
    } as unknown as Shipment,
    snapshot: {
      environment: 'SANDBOX',
      candidates: [{ accountId: id, carrierId: id }],
    } as unknown as DispatchSnapshot,
  };
  const repository = {
    existing: jest.fn().mockResolvedValue(lease.shipment),
    claim: jest.fn().mockResolvedValue(lease),
    context: jest.fn().mockReturnValue({}),
    defer: jest.fn(),
    deferLabel: jest.fn(),
    confirm: jest.fn(),
    labelSaved: jest.fn(),
    absent: jest.fn(),
    failure: jest.fn(),
    requested: jest.fn(),
    hasCancelIntent: jest.fn().mockResolvedValue(false),
    claimCancel: jest.fn().mockResolvedValue({ lease, attemptId: 'attempt-1' }),
    cancelStillEligible: jest.fn().mockResolvedValue(true),
    cancelConfirmed: jest.fn(),
    cancelUnknown: jest.fn(),
    cancelRefused: jest.fn(),
  };
  const directory = {
    resolve: jest.fn().mockResolvedValue({
      carrier: 'GHN',
      environment: 'SANDBOX',
      baseUrl: 'https://test.invalid',
      apiToken: 'test-only',
    }),
  };
  const client = {
    resolve: jest.fn(),
    create: jest.fn(),
    cancel: jest.fn(),
    label: jest.fn().mockResolvedValue(Buffer.from('%PDF-test')),
  };
  const breaker = {
    acquire: jest.fn().mockResolvedValue({ allowed: false, state: 'OPEN' }),
    report: jest.fn(),
  };
  const labels = { put: jest.fn(), get: jest.fn() };
  const service = new DispatchService(
    repository as unknown as DispatchRepository,
    new ConfigService(),
    {} as RatingService,
    directory as unknown as DispatchCarrierDirectory,
    {} as CarrierRateQuoteService,
    {} as DispatchRuleReader,
    {} as RuleEngine,
    breaker as unknown as RedisCarrierBreaker,
    client as unknown as CarrierBookingClient,
    labels as ShipmentLabelStorage,
  );
  return { job, lease, repository, client, labels, service, breaker };
}
describe('Dispatch crash recovery orchestration', () => {
  it('unresolved lookup holds active booking without create, fallback or label', async () => {
    const h = harness();
    h.client.resolve.mockResolvedValue({
      kind: 'UNRESOLVED',
      reason: 'LOOKUP_UNAVAILABLE',
    });
    await h.service.process(h.job);
    expect(h.repository.defer).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'LOOKUP_UNAVAILABLE',
      true,
      30000,
    );
    expect(h.client.create).not.toHaveBeenCalled();
    expect(h.repository.failure).not.toHaveBeenCalled();
    expect(h.labels.put).not.toHaveBeenCalled();
  });
  it('lookup FOUND adopts the same booking and privately persists its label', async () => {
    const h = harness();
    h.client.resolve.mockResolvedValue({
      kind: 'FOUND',
      trackingNumber: 'TEST123',
    });
    await h.service.process(h.job);
    expect(h.repository.confirm).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'TEST123',
      undefined,
      undefined,
    );
    expect(h.labels.put).toHaveBeenCalledWith(
      `shipment-labels/${id}/${id}.pdf`,
      Buffer.from('%PDF-test'),
    );
    expect(h.repository.labelSaved).toHaveBeenCalled();
    expect(h.client.create).not.toHaveBeenCalled();
  });
  it('label storage failure after confirmation never regresses to UNKNOWN', async () => {
    const h = harness();
    h.client.resolve.mockResolvedValue({
      kind: 'FOUND',
      trackingNumber: 'TEST123',
    });
    h.labels.put.mockRejectedValue(new Error('test fault'));
    await h.service.process(h.job);
    expect(h.repository.deferLabel).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'DISPATCH.DEPENDENCY_FAILURE',
      expect.any(Number),
    );
    expect(h.repository.defer).not.toHaveBeenCalled();
    expect(h.client.create).not.toHaveBeenCalled();
    expect(h.repository.failure).not.toHaveBeenCalled();
  });
  it('verified absence releases only uncertainty and schedules the same reference later', async () => {
    const h = harness();
    h.client.resolve.mockResolvedValue({
      kind: 'ABSENT',
      evidenceCode: 'TEST_VERIFIED_ABSENT',
    });
    await h.service.process(h.job);
    expect(h.repository.absent).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'TEST_VERIFIED_ABSENT',
    );
    expect(h.client.create).not.toHaveBeenCalled();
  });
  it('confirmed booking retries only label retrieval', async () => {
    const h = harness('CONFIRMED');
    await h.service.process(h.job);
    expect(h.client.label).toHaveBeenCalled();
    expect(h.client.create).not.toHaveBeenCalled();
    expect(h.client.resolve).not.toHaveBeenCalled();
  });
  it('open breaker advances an unrequested candidate without HTTP create', async () => {
    const h = harness('INTENT');
    await h.service.process(h.job);
    expect(h.repository.failure).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'DISPATCH.CIRCUIT_OPEN',
      null,
    );
    expect(h.client.create).not.toHaveBeenCalled();
  });
});

describe('Dispatch cancellation orchestration', () => {
  const uncertain = new ApplicationError({
    category: 'DEPENDENCY_UNAVAILABLE',
    code: 'DISPATCH.CANCELLATION_OUTCOME_UNCERTAIN',
    message: 'uncertain',
  });
  const handover = new ApplicationError({
    category: 'CONFLICT',
    code: 'DISPATCH.CANCELLATION_HANDOVER_STARTED',
    message: 'handover',
  });

  it('cancels by stable reference and only then marks the booking CANCELLED', async () => {
    const h = harness('CONFIRMED');
    h.client.cancel.mockResolvedValue(undefined);

    await expect(h.service.cancel(h.job)).resolves.toBe('CANCELLED');

    expect(h.client.cancel).toHaveBeenCalledWith(
      expect.anything(),
      'TEST123',
      `orca-${id}`,
    );
    expect(h.repository.cancelConfirmed).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'attempt-1',
    );
    expect(h.repository.cancelUnknown).not.toHaveBeenCalled();
  });

  it('keeps the booking active as CANCEL_UNKNOWN when the carrier outcome is uncertain', async () => {
    const h = harness('CONFIRMED');
    h.client.cancel.mockRejectedValue(uncertain);

    await expect(h.service.cancel(h.job)).resolves.toBe('UNKNOWN');

    expect(h.repository.cancelUnknown).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'attempt-1',
      'DISPATCH.CANCELLATION_OUTCOME_UNCERTAIN',
      30000,
    );
    expect(h.repository.cancelConfirmed).not.toHaveBeenCalled();
  });

  it('treats an unclassified transport error as uncertain, never as cancelled', async () => {
    const h = harness('CONFIRMED');
    h.client.cancel.mockRejectedValue(new Error('socket hang up'));

    await expect(h.service.cancel(h.job)).resolves.toBe('UNKNOWN');

    expect(h.repository.cancelUnknown).toHaveBeenCalled();
    expect(h.repository.cancelConfirmed).not.toHaveBeenCalled();
  });

  it('refuses without reversal when the carrier already started handover', async () => {
    const h = harness('CONFIRMED');
    h.client.cancel.mockRejectedValue(handover);

    await expect(h.service.cancel(h.job)).resolves.toBe('REFUSED');

    expect(h.repository.cancelRefused).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'attempt-1',
      'DISPATCH.CANCELLATION_HANDOVER_STARTED',
    );
    expect(h.repository.cancelConfirmed).not.toHaveBeenCalled();
  });

  it('skips without any carrier call when no cancellable booking can be claimed', async () => {
    const h = harness('CONFIRMED');
    h.repository.claimCancel.mockResolvedValue(null);

    await expect(h.service.cancel(h.job)).resolves.toBe('SKIPPED');

    expect(h.client.cancel).not.toHaveBeenCalled();
  });

  it('skips and never calls the carrier when the return arrived after the cancel request', async () => {
    const h = harness('CONFIRMED');
    h.repository.cancelStillEligible.mockResolvedValue(false);

    await expect(h.service.cancel(h.job)).resolves.toBe('SKIPPED');

    expect(h.client.cancel).not.toHaveBeenCalled();
    expect(h.repository.cancelConfirmed).not.toHaveBeenCalled();
    expect(h.repository.cancelUnknown).not.toHaveBeenCalled();
    expect(h.repository.cancelRefused).not.toHaveBeenCalled();
  });
});

describe('Dispatch job routing for operator cancellation', () => {
  it('routes a package with a cancel intent to cancellation, never to booking', async () => {
    const h = harness('CONFIRMED');
    h.repository.hasCancelIntent.mockResolvedValue(true);
    h.client.cancel.mockResolvedValue(undefined);

    await h.service.process(h.job);

    expect(h.client.cancel).toHaveBeenCalled();
    expect(h.repository.cancelConfirmed).toHaveBeenCalled();
    expect(h.repository.claim).not.toHaveBeenCalled();
    expect(h.client.create).not.toHaveBeenCalled();
  });
});
