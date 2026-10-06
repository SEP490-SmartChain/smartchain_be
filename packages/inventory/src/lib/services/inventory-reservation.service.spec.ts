import type { InventoryClock } from '../adapters/inventory-clock';
import type {
  ActiveReservation,
  ActiveReservationPage,
  ReleasedReservation,
} from '../domain/inventory-reservation.types';
import { InventoryReservationRepository } from '../repositories/inventory-reservation.repository';
import { InventoryReservationService } from './inventory-reservation.service';

const tenantId = '00000000-0000-4000-8000-000000000002';
const actorUserId = '00000000-0000-4000-8000-000000000001';
const fulfillmentOrderId = '00000000-0000-4000-8000-000000000040';
const now = new Date('2026-09-24T03:00:00.000Z');
const releaseContext = {
  actorScope: 'PLATFORM' as const,
  platformUserId: actorUserId,
  tenantId,
  action: 'inventory.update' as const,
};

const released: ReleasedReservation = {
  reservationId: '00000000-0000-4000-8000-000000000050',
  productId: '00000000-0000-4000-8000-000000000010',
  warehouseId: '00000000-0000-4000-8000-000000000030',
  qty: 2,
  onHandQtyAfter: 10,
  reservedQtyAfter: 0,
  availableQtyAfter: 10,
};

const reservation: ActiveReservation = {
  id: '00000000-0000-4000-8000-000000000050',
  fulfillmentOrderId,
  parentOrderCode: 'DH1234',
  fulfillmentSequenceNo: 1,
  productId: '00000000-0000-4000-8000-000000000010',
  sku: 'SKU-001',
  productName: 'Sample Product',
  warehouseId: '00000000-0000-4000-8000-000000000030',
  warehouseCode: 'HN-01',
  warehouseName: 'Ha Noi Hub',
  qty: 2,
  createdAt: new Date('2026-09-24T02:30:00.000Z'),
  expiresAt: new Date('2026-09-24T03:00:00.000Z'),
  ttlRemainingSeconds: 1500,
};

function harness() {
  const repository: jest.Mocked<InventoryReservationRepository> = {
    list: jest.fn(),
    summarize: jest.fn(),
    releaseActiveForFulfillmentOrder: jest.fn(),
  };
  const clock: jest.Mocked<InventoryClock> = { now: jest.fn(() => now) };
  return {
    repository,
    service: new InventoryReservationService(repository, clock),
  };
}

describe('InventoryReservationService.releaseFulfillmentOrderReservations', () => {
  it('returns the released reservations when the repository releases them', async () => {
    const h = harness();
    h.repository.releaseActiveForFulfillmentOrder.mockResolvedValue({
      status: 'RELEASED',
      releasedReservations: [released],
    });

    await expect(
      h.service.releaseFulfillmentOrderReservations(
        { tenantId, fulfillmentOrderId, actorUserId },
        releaseContext,
      ),
    ).resolves.toEqual({
      fulfillmentOrderId,
      releasedReservations: [released],
    });

    expect(h.repository.releaseActiveForFulfillmentOrder).toHaveBeenCalledWith(
      { tenantId, fulfillmentOrderId, actorUserId, reason: 'MANUAL', now },
      releaseContext,
    );
  });

  it('rejects with INVENTORY.RESERVATION_NOT_FOUND when the fulfillment order holds no reservation', async () => {
    const h = harness();
    h.repository.releaseActiveForFulfillmentOrder.mockResolvedValue({
      status: 'NOT_FOUND',
    });

    await expect(
      h.service.releaseFulfillmentOrderReservations(
        { tenantId, fulfillmentOrderId, actorUserId },
        releaseContext,
      ),
    ).rejects.toMatchObject({
      code: 'INVENTORY.RESERVATION_NOT_FOUND',
      category: 'NOT_FOUND',
      retryable: false,
    });
  });

  it('rejects with INVENTORY.RESERVATION_NOT_ACTIVE when no reservation is still active', async () => {
    const h = harness();
    h.repository.releaseActiveForFulfillmentOrder.mockResolvedValue({
      status: 'NOT_ACTIVE',
    });

    await expect(
      h.service.releaseFulfillmentOrderReservations(
        { tenantId, fulfillmentOrderId, actorUserId },
        releaseContext,
      ),
    ).rejects.toMatchObject({
      code: 'INVENTORY.RESERVATION_NOT_ACTIVE',
      category: 'CONFLICT',
      retryable: false,
    });
  });
});

describe('InventoryReservationService.listActiveReservations', () => {
  const mockContext = {
    actorScope: 'TENANT' as const,
    sellerUserId: actorUserId,
    tenantId,
    action: 'inventory.read' as const,
  };

  it('returns the repository page for the tenant, filter and current clock time', async () => {
    const h = harness();
    const page: ActiveReservationPage = {
      items: [reservation],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    };
    h.repository.list.mockResolvedValue(page);
    const filter = { limit: 20, fulfillmentOrderId };

    await expect(
      h.service.listActiveReservations(tenantId, filter, mockContext),
    ).resolves.toEqual(page);

    expect(h.repository.list).toHaveBeenCalledWith(
      tenantId,
      filter,
      now,
      mockContext,
    );
  });
});

describe('InventoryReservationService.getReservationSummary', () => {
  const mockContext = {
    actorScope: 'TENANT' as const,
    sellerUserId: actorUserId,
    tenantId,
    action: 'inventory.read' as const,
  };

  it('returns the repository summary for the tenant at the current clock time', async () => {
    const h = harness();
    h.repository.summarize.mockResolvedValue({ activeReservations: 4 });

    await expect(
      h.service.getReservationSummary(tenantId, mockContext),
    ).resolves.toEqual({
      activeReservations: 4,
    });

    expect(h.repository.summarize).toHaveBeenCalledWith(
      tenantId,
      now,
      mockContext,
    );
  });
});
