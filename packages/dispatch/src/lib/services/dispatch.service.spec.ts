import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import type { Shipment } from '@prisma/client';
import type { DispatchCarrierDirectory } from '@smartchain/catalog';
import type { RatingService } from '@smartchain/rating';
import type { DispatchRuleReader, RuleEngine } from '@smartchain/rules';
import { ShipmentLabelStorage } from '@smartchain/shared';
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
    confirm: jest.fn(),
    labelSaved: jest.fn(),
    absent: jest.fn(),
    failure: jest.fn(),
    requested: jest.fn(),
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
    expect(h.repository.defer).toHaveBeenCalledWith(
      h.job,
      h.lease,
      'DISPATCH.DEPENDENCY_FAILURE',
      false,
      30000,
      undefined,
    );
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
