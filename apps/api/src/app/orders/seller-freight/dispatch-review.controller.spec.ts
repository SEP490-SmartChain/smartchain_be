import 'reflect-metadata';
import type { DispatchReviewPort } from '@orca/dispatch';
import type { AuthPrincipal } from '@orca/iam';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { DispatchReviewController } from './dispatch-review.controller';
import {
  ConfirmDispatchDto,
  DispatchSuggestionsDto,
} from './dispatch-review.dto';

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
const optionRef = '00001031-0000-4000-8000-000000000001';

describe('DispatchReviewController', () => {
  const review: DispatchReviewPort = { suggest: jest.fn(), confirm: jest.fn() };
  const controller = new DispatchReviewController(review);
  beforeEach(() => jest.resetAllMocks());

  it('passes only the tenant identity from the active owner and returns the agreed batch payload', async () => {
    const results = [{ orderId, state: 'ACCEPTED' }] as const;
    jest.mocked(review.confirm).mockResolvedValue(results);
    await expect(
      controller.confirm(owner, 'dispatch-key', {
        items: [{ orderId, optionRef }],
      }),
    ).resolves.toEqual({ items: results });
    expect(review.confirm).toHaveBeenCalledWith(
      {
        tenantId: owner.tenantId,
        sellerUserId: owner.userId,
        sellerStatus: 'ACTIVE',
      },
      [{ orderId, optionRef }],
      'dispatch-key',
    );
  });

  it('rejects unavailable sellers, staff, and invalid confirmation keys before any write', async () => {
    const dto = { items: [{ orderId, optionRef }] };
    await expect(
      controller.confirm({ ...owner, serviceStatus: 'SUSPENDED' }, 'key', dto),
    ).rejects.toMatchObject({ code: 'AUTH.ACCOUNT_SUSPENDED' });
    await expect(
      controller.confirm({ ...owner, roles: ['SELLER_STAFF'] }, 'key', dto),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
    await expect(
      controller.confirm(owner, undefined, dto),
    ).rejects.toMatchObject({ code: 'ORDERS.INVALID_IDEMPOTENCY_KEY' });
    expect(review.confirm).not.toHaveBeenCalled();
  });

  it('D11 accepts a boolean quote validity opt-in for the owner and rejects invalid values', async () => {
    const request = { deliveryTier: 'ECONOMY', items: [{ orderId }] };
    const validation = { whitelist: true, forbidNonWhitelisted: true };
    const dto = plainToInstance(DispatchSuggestionsDto, {
      ...request,
      includeQuoteValidity: true,
    });
    await expect(validate(dto, validation)).resolves.toEqual([]);
    await controller.suggest(owner, dto);
    expect(review.suggest).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: owner.tenantId }),
      dto,
    );
    for (const invalid of [null, 'true', 1]) {
      const bad = plainToInstance(DispatchSuggestionsDto, {
        ...request,
        includeQuoteValidity: invalid,
      });
      await expect(validate(bad, validation)).resolves.toContainEqual(
        expect.objectContaining({ property: 'includeQuoteValidity' }),
      );
    }
  });

  it('validates ten unique order IDs and rejects duplicate and injected fields', async () => {
    const ids = Array.from(
      { length: 10 },
      (_, index) =>
        '00001030-0000-4000-8000-' + (index + 1).toString().padStart(12, '0'),
    );
    const batch = plainToInstance(DispatchSuggestionsDto, {
      items: ids.map((id) => ({ orderId: id })),
      deliveryTier: 'ECONOMY',
    });
    await expect(
      validate(batch, { whitelist: true, forbidNonWhitelisted: true }),
    ).resolves.toEqual([]);
    const invalid = plainToInstance(ConfirmDispatchDto, {
      items: [
        { orderId, optionRef },
        { orderId, optionRef, amountVnd: '1' },
      ],
    });
    await expect(
      validate(invalid, { whitelist: true, forbidNonWhitelisted: true }),
    ).resolves.toContainEqual(
      expect.objectContaining({
        property: 'items',
        constraints: expect.objectContaining({
          arrayUnique: expect.any(String),
        }),
      }),
    );
  });
});
