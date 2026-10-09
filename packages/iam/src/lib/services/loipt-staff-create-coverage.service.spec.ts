import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { CreateStaffAccountDto } from '../dto/staff-account.dto';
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

it('FE-15.03 UTC0004: Email has surrounding spaces and mixed case; valid fixed SELLER_STAFF role.', async () => {
  const h = harness(),
    dto = plainToInstance(CreateStaffAccountDto, {
      email: ' Staff@Example.test ',
      fullName: 'Test Staff',
      roleCode: 'SELLER_STAFF',
      permissionScopes: [],
    }),
    pending = { ...staff, status: 'PENDING' as const, lastSessionAt: null };
  Object.freeze(dto);
  h.repository.create.mockResolvedValue(pending);
  await expect(h.service.create(admin, dto)).resolves.toBe(pending);
  expect(dto.email).toBe(' Staff@Example.test ');
  expect(h.repository.create).toHaveBeenCalledWith(
    {
      tenantId: admin.tenantId,
      email: 'staff@example.test',
      fullName: 'Test Staff',
      roleCode: 'SELLER_STAFF',
      invitedBy: admin.userId,
      createdAt: now,
    },
    50,
  );
  expect(h.passwordHasher.hash).not.toHaveBeenCalled();
});
it('FE-15.03 UTC0005: Configured staff quota is 1.', async () => {
  const h = harness(1),
    dto = plainToInstance(CreateStaffAccountDto, {
      email: staff.email,
      fullName: staff.fullName,
      roleCode: 'SELLER_STAFF',
      permissionScopes: [],
    });
  h.repository.create.mockResolvedValue(staff);
  await h.service.create(admin, dto);
  expect(h.repository.create.mock.calls[0]?.[1]).toBe(1);
});
it('FE-15.03 UTC0006: Invitation repository rejects the create request.', async () => {
  const h = harness(),
    error = new Error('Synthetic invitation rejection'),
    dto = plainToInstance(CreateStaffAccountDto, {
      email: staff.email,
      fullName: staff.fullName,
      roleCode: 'SELLER_STAFF',
      permissionScopes: [],
    });
  h.repository.create.mockRejectedValue(error);
  await expect(h.service.create(admin, dto)).rejects.toBe(error);
  expect(h.repository.create).toHaveBeenCalledTimes(1);
  expect(h.passwordHasher.hash).not.toHaveBeenCalled();
});
