import 'reflect-metadata';
import { MockControlService } from './mock-control.service';
import { Mock3plStore, type MockShipment } from './mock3pl.store';
import { Mock3plService } from './mock3pl.service';
import type { MockManualEventDto } from './mock3pl.dto';

jest.mock('./mock3pl.store');
jest.mock('./mock3pl.service');
const waybill = 'GHN-0123456789abcdef0123';
const base: MockShipment = {
  carrierCode: 'GHN',
  scenarioId: 'test',
  accountRef: 'account',
  packageRef: 'parcel',
  waybill,
  fingerprint: 'hash',
  codVnd: '100000',
  returnFeeVnd: '10000',
  shippingFeeVnd: '19000',
  createdAt: '2026-11-21T00:00:00Z',
  status: 'CREATED',
  scenarioCode: 'HAPPY',
  weightGram: 1000,
  chargeableWeightG: 1000,
};
function setup(status = 'CREATED') {
  const store = jest.mocked(new Mock3plStore());
  const simulator = jest.mocked(new Mock3plService(store));
  let row = { ...base, status };
  store.findByWaybill.mockImplementation(async () => row);
  store.command.mockResolvedValue(null);
  store.shipmentKey.mockReturnValue('GHN:account:parcel');
  store.pause.mockResolvedValue(true);
  store.queueCommand.mockImplementation(async (event) => {
    row = {
      ...row,
      status: event.status,
      updatedAt: event.occurredAt,
      latestEvent: event,
    };
    return event;
  });
  simulator.deliverCallback.mockResolvedValue(undefined);
  simulator.profile.mockResolvedValue({
    weightStepG: 500,
    includedWeightG: 1000,
    additionalWeightFeeVnd: '2500',
    addressChangeFeeVnd: '5000',
  } as never);
  return {
    store,
    simulator,
    service: new MockControlService(store, simulator),
  };
}
const command: MockManualEventDto = {
  scenarioId: 'test',
  requestRef: 'manual-1',
  eventCode: 'PICKED_UP',
};
describe('Manual simulator controls', () => {
  afterEach(() => jest.clearAllMocks());
  it('projects allowed manual controls from the authoritative simulator state', async () => {
    const h = setup();
    h.store.all.mockResolvedValue([
      { ...base, status: 'CREATED' },
      { ...base, status: 'RETURNED' },
    ]);
    const rows = await h.service.list('test');
    expect(rows[0]?.allowedEvents).toContain('PICKED_UP');
    expect(rows[1]?.allowedEvents).toEqual([]);
  });
  it('atomically queues a signed pickup event with masked directory metadata', async () => {
    const h = setup();
    expect(await h.service.emit(waybill, command)).toEqual({
      accepted: true,
      eventId: waybill + ':manual:manual-1',
    });
    expect(h.store.queueCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        version: 2,
        manual: true,
        status: 'PICKED_UP',
        courier: expect.objectContaining({ phoneMasked: '09xx***100' }),
      }),
      'CREATED',
      base.createdAt,
    );
    expect(h.simulator.deliverCallback).toHaveBeenCalled();
  });
  it('rejects terminal-state advancement without queueing a callback', async () => {
    const h = setup('DELIVERED');
    await expect(h.service.emit(waybill, command)).rejects.toThrow(
      'MOCK_INVALID_EVENT_TRANSITION',
    );
    expect(h.store.queueCommand).not.toHaveBeenCalled();
  });
  it('requires explicit failure reasons', async () => {
    const h = setup('IN_TRANSIT');
    await expect(
      h.service.emit(waybill, { ...command, eventCode: 'DELIVERY_FAILED' }),
    ).rejects.toThrow('MOCK_FAILURE_REASON_REQUIRED');
    expect(h.store.queueCommand).not.toHaveBeenCalled();
  });
  it('replays the same command id without changing state twice and rejects changed payloads', async () => {
    const h = setup();
    await h.service.emit(waybill, command);
    const prior = h.store.queueCommand.mock.calls[0]?.[0];
    if (!prior) throw new Error('Expected queued command');
    h.store.command.mockResolvedValue(prior);
    h.store.queueCommand.mockClear();
    await expect(h.service.emit(waybill, command)).resolves.toMatchObject({
      accepted: true,
    });
    expect(h.store.queueCommand).not.toHaveBeenCalled();
    await expect(
      h.service.emit(waybill, { ...command, eventCode: 'PICKUP_ASSIGNED' }),
    ).rejects.toThrow('MOCK_COMMAND_REFERENCE_CONFLICT');
  });
  it('calculates a reweigh adjustment by tariff steps while keeping the booked fee untouched', async () => {
    const h = setup('IN_TRANSIT');
    await h.service.emit(waybill, {
      ...command,
      eventCode: 'REWEIGH',
      weightGram: 1501,
    });
    expect(h.store.queueCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        settlementShippingFeeVnd: '24000',
        weightGram: 1501,
      }),
      'IN_TRANSIT',
      base.createdAt,
    );
  });
  it('keeps reweigh tariffs frozen after a profile edit and respects volumetric grams', async () => {
    const h = setup('IN_TRANSIT');
    h.store.findByWaybill.mockResolvedValue({
      ...base,
      status: 'IN_TRANSIT',
      volumetricWeightG: 1700,
      chargeableWeightG: 1700,
      shippingFeeVnd: '21000',
      tariff: {
        includedWeightG: 1000,
        weightStepG: 500,
        additionalWeightFeeVnd: '1000',
        addressChangeFeeVnd: '1000',
      },
    });
    await h.service.emit(waybill, {
      ...command,
      eventCode: 'REWEIGH',
      weightGram: 1500,
    });
    expect(h.store.queueCommand.mock.calls[0]?.[0]).toMatchObject({
      settlementShippingFeeVnd: '21000',
      weightGram: 1500,
    });
    expect(h.simulator.profile).not.toHaveBeenCalled();
  });
  it('refuses stale concurrent commands', async () => {
    const h = setup();
    h.store.queueCommand.mockResolvedValue('STALE');
    await expect(h.service.emit(waybill, command)).rejects.toThrow(
      'MOCK_SHIPMENT_CHANGED',
    );
    expect(h.simulator.deliverCallback).not.toHaveBeenCalled();
  });
  it('steps through a scenario and can stop after one step', async () => {
    const h = setup();
    expect(await h.service.fastForward('test', waybill, 'fast', 1)).toEqual({
      accepted: true,
      emitted: 1,
    });
    expect(h.store.queueCommand.mock.calls[0]?.[0].eventCode).toBe('PICKED_UP');
  });
});
