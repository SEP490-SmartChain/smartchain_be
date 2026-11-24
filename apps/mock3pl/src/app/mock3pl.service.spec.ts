import 'reflect-metadata';
import { createHash } from 'node:crypto';
import {
  Mock3plService,
  callbackSignature,
  mockSample,
} from './mock3pl.service';
import { Mock3plStore, type MockShipment } from './mock3pl.store';
import { MockProfileDto } from './mock3pl.dto';

jest.mock('./mock3pl.store');
const input = {
  scenarioId: 'test',
  accountRef: 'account',
  packageRef: 'parcel',
  weightGram: 1000,
  lengthCm: '10',
  widthCm: '10',
  heightCm: '10',
  codVnd: '100000',
};
describe('Mock3plService', () => {
  let store: jest.Mocked<Mock3plStore>, service: Mock3plService;
  beforeEach(() => {
    store = jest.mocked(new Mock3plStore());
    service = new Mock3plService(store);
    store.profile.mockResolvedValue(null);
    store.sequence.mockResolvedValue(1);
    store.scenarios.mockResolvedValue(['test']);
    store.claim.mockResolvedValue([]);
    store.shipmentKey.mockImplementation((c, a, p) => `${c}:${a}:${p}`);
    store.create.mockImplementation(async (record) => ({
      record,
      created: true,
    }));
  });
  afterEach(() => {
    service.onModuleDestroy();
    jest.restoreAllMocks();
    jest.useRealTimers();
    jest.clearAllMocks();
  });
  it('retains the v1 payload fingerprint when optional province fields are absent', async () => {
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([1000, '10', '10', '10', '100000']))
      .digest('hex');
    store.create.mockImplementation(async (record) => ({
      record: { ...record, fingerprint },
      created: false,
    }));
    expect(await service.create('GHN', input)).toMatchObject({
      packageRef: 'parcel',
      chargedFeeVnd: '19000',
    });
  });
  it('quotes and commits the same fee, then preserves it after the tariff changes', async () => {
    const route = {
      ...input,
      originProvince: 'Hà Nội',
      destinationProvince: 'Hồ Chí Minh',
      weightGram: 1501,
    };
    const quote = await service.quote('GHN', route);
    const booked = await service.create('GHN', route);
    expect(quote.chargedFeeVnd).toBe('40000');
    expect(booked.chargedFeeVnd).toBe(quote.chargedFeeVnd);
    const committed = store.create.mock.calls[0]?.[0];
    if (!committed) throw new Error('Expected shipment');
    store.profile.mockResolvedValue(
      JSON.stringify({ ...new MockProfileDto(), interRegionFeeVnd: '90000' }),
    );
    store.create.mockResolvedValue({ record: committed, created: false });
    expect((await service.create('GHN', route)).chargedFeeVnd).toBe('40000');
    store.all.mockResolvedValue([{ ...committed, status: 'DELIVERED' }]);
    expect(await service.settlement('test', 'GHN', 'batch')).toContain(
      'DELIVERED,100000,40000,0,60000',
    );
  });
  it('quotes without creating a shipment', async () => {
    expect(await service.quote('GHN', input)).toMatchObject({
      chargedFeeVnd: '19000',
    });
    expect(store.create).not.toHaveBeenCalled();
  });
  it('keeps manual QA labels pending and cancellable without queued delivery events', async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      MOCK_AUTO_TRACKING: 'false',
    });
    jest.useFakeTimers();
    service.onModuleInit();
    const created = await service.create('GHN', input);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(store.claim).toHaveBeenCalledWith('test', expect.any(Number), true);
    expect(store.advance).not.toHaveBeenCalled();
    expect(store.create.mock.calls[0]?.[1]).toEqual([]);
    const record = store.create.mock.calls[0]?.[0];
    if (!record) throw new Error('Expected committed manual label');
    expect(record.status).toBe('CREATED');
    store.cancel.mockResolvedValue({ ...record, status: 'CANCELLED' });
    expect(await service.cancel('GHN', input)).toMatchObject({
      waybill: created.waybill,
      packageRef: input.packageRef,
      status: 'CANCELLED',
    });
  });
  it.each(['GHN', 'GHTK', 'VIETTEL_POST'])(
    'creates a stable label and tracking events for %s',
    async (carrier) => {
      const result = await service.create(carrier, input);
      expect(result).toMatchObject({
        carrierCode: carrier,
        packageRef: 'parcel',
        status: 'CREATED',
        codVnd: '100000',
      });
      expect(result.labelPath).toContain(result.waybill);
      expect(store.create.mock.calls[0]?.[1].map((e) => e.status)).toEqual([
        'PICKED_UP',
        'IN_TRANSIT',
        'IN_TRANSIT',
        'IN_TRANSIT',
        'IN_TRANSIT',
        'DELIVERED',
      ]);
    },
  );
  it('rejects a carrier at 100% error without committing a label', async () => {
    store.profile.mockResolvedValue(
      JSON.stringify({ ...new MockProfileDto(), errorRate: 1 }),
    );
    await expect(service.create('GHTK', input)).rejects.toThrow(
      'MOCK_CARRIER_REJECTED',
    );
    expect(store.create).not.toHaveBeenCalled();
  });
  it.each(['BEFORE_COMMIT', 'AFTER_COMMIT'] as const)(
    'distinguishes timeout %s and lookup evidence',
    async (stage) => {
      jest.useFakeTimers();
      store.profile.mockResolvedValue(
        JSON.stringify({
          ...new MockProfileDto(),
          timeoutRate: 1,
          timeoutMs: 100,
          timeoutStage: stage,
        }),
      );
      const promise = service.create('GHTK', input);
      const assertion = expect(promise).rejects.toThrow(
        'MOCK_UNCERTAIN_OUTCOME_LOOKUP_REQUIRED',
      );
      await jest.advanceTimersByTimeAsync(101);
      await assertion;
      expect(store.create).toHaveBeenCalledTimes(
        stage === 'BEFORE_COMMIT' ? 0 : 1,
      );
    },
  );
  it('rejects the same reference when its payload differs', async () => {
    store.create.mockImplementation(async (r) => ({
      record: { ...r, fingerprint: 'different' },
      created: false,
    }));
    await expect(service.create('GHN', input)).rejects.toThrow(
      'MOCK_REFERENCE_PAYLOAD_MISMATCH',
    );
  });
  // A real parcel fails delivery before it is returned; ORCA tracking rejects IN_TRANSIT → RETURNING.
  it('schedules the return branch deterministically', async () => {
    store.profile.mockResolvedValue(
      JSON.stringify({ ...new MockProfileDto(), returnRate: 1 }),
    );
    await service.create('GHTK', input);
    expect(store.create.mock.calls[0]?.[1].map((e) => e.status)).toEqual([
      'PICKED_UP',
      'IN_TRANSIT',
      'IN_TRANSIT',
      'IN_TRANSIT',
      'IN_TRANSIT',
      'DELIVERY_FAILED',
      'IN_TRANSIT',
      'DELIVERY_FAILED',
      'IN_TRANSIT',
      'DELIVERY_FAILED',
      'RETURNING',
      'RETURNED',
    ]);
  });
  it('exports exact COD only for delivered labels and keeps return cost separate', async () => {
    const row: MockShipment = {
      ...input,
      carrierCode: 'GHN',
      waybill: 'GHN-label',
      fingerprint: 'hash',
      status: 'DELIVERED',
      createdAt: '2026-10-12T00:00:00.000Z',
      returnFeeVnd: '10000',
      shippingFeeVnd: '19000',
    };
    store.all.mockResolvedValue([
      row,
      { ...row, waybill: 'GHN-return', status: 'RETURNED' },
      { ...row, waybill: 'GHN-pending', status: 'CREATED' },
    ]);
    expect(await service.settlement('test', 'GHN', 'batch')).toContain(
      'GHN-label,DELIVERED,100000,19000,0,81000',
    );
    expect(await service.settlement('test', 'GHN', 'batch')).toContain(
      'GHN-return,RETURNED,0,19000,10000,-29000',
    );
    expect(await service.settlement('test', 'GHN', 'batch')).not.toContain(
      'GHN-pending',
    );
  });
  it('binds HMAC to exact body bytes and timestamp', () => {
    expect(callbackSignature('test-secret', '10', '{}')).toBe(
      callbackSignature('test-secret', '10', '{}'),
    );
    expect(callbackSignature('test-secret', '11', '{}')).not.toBe(
      callbackSignature('test-secret', '10', '{}'),
    );
    expect(callbackSignature('test-secret', '10', '{ }')).not.toBe(
      callbackSignature('test-secret', '10', '{}'),
    );
    expect(mockSample(1, 'ref')).toBe(mockSample(1, 'ref'));
  });
});
