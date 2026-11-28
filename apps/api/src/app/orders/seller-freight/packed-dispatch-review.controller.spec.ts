import 'reflect-metadata';
import type { PrismaService } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';

import { PackedDispatchReviewController } from './packed-dispatch-review.controller';

const owner: AuthPrincipal = {
  userId: '00000200-0000-4000-8000-000000000001',
  tenantId: '00000100-0000-4000-8000-000000000001',
  sessionId: '00000999-0000-4000-8000-000000000001',
  actorScope: 'TENANT',
  email: 'owner-a@orca.test',
  fullName: 'Owner A',
  phone: null,
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
  warehouseIds: [],
  serviceStatus: 'ACTIVE',
};
const orderId = '00001030-0000-4000-8000-000000000001';
const selection = {
  reviewRef: '00001030-0000-4000-8000-000000000002',
  optionRef: '00001030-0000-4000-8000-000000000003',
};

describe('PackedDispatchReviewController', () => {
  const db = { withOrcaActor: jest.fn() };
  const controller = new PackedDispatchReviewController(
    db as unknown as PrismaService,
  );
  beforeEach(() => jest.resetAllMocks());

  it('looks up reviews using the authenticated tenant and maps invisible orders to 404', async () => {
    db.withOrcaActor.mockResolvedValue([{ review: null }]);
    await expect(controller.detail(owner, orderId)).rejects.toMatchObject({
      code: 'ORDERS.NOT_FOUND',
      category: 'NOT_FOUND',
    });
    expect(db.withOrcaActor).toHaveBeenCalledWith(
      {
        actorScope: 'TENANT',
        tenantId: owner.tenantId,
        sellerUserId: owner.userId,
        action: 'orders.read',
      },
      expect.any(Function),
    );
  });

  it('returns conflict for stale terms and accepts the current review', async () => {
    db.withOrcaActor
      .mockResolvedValueOnce([{ accepted: false }])
      .mockResolvedValueOnce([{ accepted: true }]);
    await expect(
      controller.confirm(owner, orderId, selection),
    ).rejects.toMatchObject({
      code: 'ORDERS.STALE_VERSION',
      category: 'CONFLICT',
    });
    await expect(
      controller.confirm(owner, orderId, selection),
    ).resolves.toEqual({ accepted: true });
  });

  it('rejects a suspended shop before attempting Seller consent', async () => {
    await expect(
      controller.confirm(
        { ...owner, serviceStatus: 'SUSPENDED' },
        orderId,
        selection,
      ),
    ).rejects.toMatchObject({ code: 'AUTH.ACCOUNT_SUSPENDED' });
    expect(db.withOrcaActor).not.toHaveBeenCalled();
  });
});
