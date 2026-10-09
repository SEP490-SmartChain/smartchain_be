import 'reflect-metadata';
import { AuthClock } from '../adapters/auth-clock';
import { PasswordHasher } from '../adapters/password-hasher';
import type { AuthPrincipal } from '../domain/auth.types';
import type { StaffAccount } from '../domain/staff-account.types';
import { StaffAccountRepository } from '../repositories/staff-account.repository';
import { StaffAccountService } from './staff-account.service';
import { ConfigService } from '@nestjs/config';

const now = new Date('2026-09-11T02:00:00.000Z');
const admin: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  sessionId: '00000000-0000-4000-8000-000000000003',
  actorScope: 'TENANT',
  email: 'admin@example.test',
  fullName: 'Tenant Admin',
  phone: '0901234567',
  avatarUrl: null,
  roles: ['SELLER_OWNER'],
  permissions: [],
};
const staff: StaffAccount = {
  userId: '00000000-0000-4000-8000-000000000004',
  fullName: 'Test Staff',
  email: 'staff@example.test',
  phone: '0987654321',
  avatarUrl: 'https://cdn.example.test/staff.webp',
  roles: ['SELLER_STAFF'],
  lastSessionAt: new Date('2026-09-10T02:00:00.000Z'),
  status: 'ACTIVE',
};

function harness(quota = 50) {
  const repository: jest.Mocked<StaffAccountRepository> = {
    list: jest.fn(),
    changeStatus: jest.fn(),
    create: jest.fn(),
    acceptInvitation: jest.fn(),
    count: jest.fn().mockResolvedValue(0),
    updateProfile: jest.fn(),
  };
  const config = new ConfigService({
    FRONTEND_URL: 'https://app.smartchain.test',
    STAFF_QUOTA_LIMIT: quota,
  });
  const passwordHasher = {
    hash: jest.fn().mockResolvedValue('hashed-password'),
  } as unknown as PasswordHasher;
  const clock = new AuthClock();
  jest.spyOn(clock, 'now').mockReturnValue(now);
  return {
    repository,
    passwordHasher,
    service: new StaffAccountService(repository, clock, config, passwordHasher),
  };
}

it('FE-15.02 UTC0003: Repository returns an empty staff page.', async () => {
  const h = harness(),
    page = {
      items: [],
      pagination: { limit: 1, hasNext: false, nextCursor: null },
    };
  h.repository.list.mockResolvedValue(page);
  await expect(h.service.list(admin, { limit: 1 })).resolves.toBe(page);
  expect(h.repository.list).toHaveBeenCalledWith(admin.tenantId, { limit: 1 });
});
it('FE-15.02 UTC0004: Staff page has a next cursor and PENDING filter.', async () => {
  const h = harness(),
    filter = Object.freeze({
      limit: 1,
      cursor: staff.userId,
      status: 'PENDING' as const,
    }),
    page = {
      items: [staff],
      pagination: { limit: 1, hasNext: true, nextCursor: staff.userId },
    };
  h.repository.list.mockResolvedValue(page);
  await expect(h.service.list(admin, filter)).resolves.toBe(page);
  expect(h.repository.list).toHaveBeenCalledWith(admin.tenantId, filter);
});
it('FE-15.02 UTC0005: Staff list repository rejects with an outage.', async () => {
  const h = harness(),
    error = new Error('Synthetic staff list outage');
  h.repository.list.mockRejectedValue(error);
  await expect(h.service.list(admin, { limit: 20 })).rejects.toBe(error);
  expect(h.repository.list).toHaveBeenCalledTimes(1);
});
