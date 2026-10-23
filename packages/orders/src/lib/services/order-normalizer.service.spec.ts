import { OrderAddressDirectory } from '@orca/catalog';
import { PrismaService } from '@orca/db';
import { OrderNormalizerService } from './order-normalizer.service';

describe('OrderNormalizerService external address validation', () => {
  const job = { orderId: 'order', tenantId: 'seller', eventId: 'event' };
  const get = jest.fn();
  const tx = {
    $queryRaw: jest.fn(),
    order: { findFirst: jest.fn(), updateMany: jest.fn() },
    orderStatusHistory: { createMany: jest.fn() },
    outboxEvent: { createMany: jest.fn() },
  };
  const withSystemJobContext = jest.fn(async (_job, _action, action) =>
    action(tx),
  );
  const service = new OrderNormalizerService(
    { withSystemJobContext } as unknown as PrismaService,
    { get } as unknown as OrderAddressDirectory,
  );
  beforeEach(() => {
    jest.clearAllMocks();
    tx.$queryRaw.mockResolvedValue([{ held: false }]);
    get.mockResolvedValue([
      { code: '01', type: 'PROVINCE', parentCode: null },
      { code: '00008', type: 'WARD', parentCode: '01' },
    ]);
    tx.order.findFirst.mockResolvedValue({
      id: 'order',
      status: 'RECEIVED',
      toProvinceCode: '01',
      toWardCode: '00008',
    });
  });
  it('validates external codes without requiring seeded database address rows', async () => {
    await service.normalize(job);
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'VALIDATED',
          holdReason: null,
        }),
      }),
    );
    expect(tx.outboxEvent.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ type: 'order.validated' })],
      }),
    );
  });
  it('rejects a ward from another province', async () => {
    tx.order.findFirst.mockResolvedValueOnce({
      id: 'order',
      status: 'RECEIVED',
      toProvinceCode: '02',
      toWardCode: '00008',
    });
    await service.normalize(job);
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'FAILED' }),
      }),
    );
  });
  it('holds risky COD without emitting an allocation event', async () => {
    tx.$queryRaw.mockResolvedValue([{ held: true }]);
    await service.normalize(job);
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'ON_HOLD',
          holdReason: 'HOLD_RISKY_COD',
        }),
      }),
    );
    expect(tx.outboxEvent.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ type: 'order.on_hold' })],
      }),
    );
  });
  it('propagates provider outages for job retry without changing order state or holding a transaction', async () => {
    const error = new Error('Provider unavailable');
    get.mockRejectedValueOnce(error);
    await expect(service.normalize(job)).rejects.toBe(error);
    expect(withSystemJobContext).not.toHaveBeenCalled();
    expect(tx.order.updateMany).not.toHaveBeenCalled();
    expect(tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
  it('does not apply a duplicate job after the order has progressed', async () => {
    tx.order.findFirst.mockResolvedValueOnce({
      id: 'order',
      status: 'VALIDATED',
    });
    await service.normalize(job);
    expect(tx.order.updateMany).not.toHaveBeenCalled();
    expect(tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
});
