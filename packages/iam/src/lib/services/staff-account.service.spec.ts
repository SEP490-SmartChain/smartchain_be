import { AuthClock } from '../adapters/auth-clock';
import { PasswordHasher } from '../adapters/password-hasher';
import { BullStaffInvitationQueue } from '../adapters/bull-staff-invitation-queue';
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
  email: 'admin@example.test',
  fullName: 'Tenant Admin',
  roles: ['TENANT_ADMIN'],
  permissions: [],
};
const staff: StaffAccount = {
  userId: '00000000-0000-4000-8000-000000000004',
  fullName: 'Test Staff',
  email: 'staff@example.test',
  roles: ['DISPATCHER'],
  lastSessionAt: new Date('2026-09-10T02:00:00.000Z'),
  status: 'ACTIVE',
};

function harness() {
  const repository: jest.Mocked<StaffAccountRepository> = {
    list: jest.fn(),
    changeStatus: jest.fn(),
    create: jest.fn(),
    acceptInvitation: jest.fn(),
  };
  const config = new ConfigService({
    FRONTEND_URL: 'https://app.smartchain.test',
  });
  const invitationQueue = {
    enqueue: jest.fn().mockResolvedValue(undefined),
  } as unknown as BullStaffInvitationQueue;
  const passwordHasher = {
    hash: jest.fn().mockResolvedValue('hashed-password'),
  } as unknown as PasswordHasher;
  const clock = new AuthClock();
  jest.spyOn(clock, 'now').mockReturnValue(now);
  return {
    repository,
    config,
    invitationQueue,
    passwordHasher,
    service: new StaffAccountService(
      repository,
      clock,
      config,
      invitationQueue,
      passwordHasher,
    ),
  };
}

describe('StaffAccountService', () => {
  describe('create', () => {
    it('creates staff account and enqueues invitation email via BullMQ', async () => {
      const h = harness();
      h.repository.create.mockResolvedValue({
        user: staff,
        rawToken: 'mock-token-123',
      });

      const result = await h.service.create(admin, {
        email: 'staff@example.test',
        fullName: 'Test Staff',
        roleCode: 'DISPATCHER',
      });

      expect(result).toEqual(staff);
      expect(h.repository.create).toHaveBeenCalledWith({
        tenantId: admin.tenantId,
        email: 'staff@example.test',
        fullName: 'Test Staff',
        roleCode: 'DISPATCHER',
        invitedBy: admin.userId,
        createdAt: now,
      });
      // Fix P1 #3: email is now queued async, not sent directly
      expect(h.invitationQueue.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          toEmail: 'staff@example.test',
          fullName: 'Test Staff',
          inviteUrl:
            'https://app.smartchain.test/accept-invite?token=mock-token-123',
        }),
      );
    });
  });

  describe('acceptInvitation', () => {
    it('activates account when token is valid', async () => {
      const h = harness();
      const activatedStaff = { ...staff, status: 'ACTIVE' as const };
      h.repository.acceptInvitation.mockResolvedValue(activatedStaff);

      const result = await h.service.acceptInvitation({
        rawToken: 'valid-token',
        newPassword: 'NewPass@123',
      });

      expect(result).toEqual(activatedStaff);
      expect(h.passwordHasher.hash).toHaveBeenCalledWith('NewPass@123');
      expect(h.repository.acceptInvitation).toHaveBeenCalledWith(
        expect.objectContaining({
          rawToken: 'valid-token',
          passwordHash: 'hashed-password',
        }),
      );
    });

    it('throws IAM.INVITATION_INVALID when token is invalid or expired', async () => {
      const h = harness();
      h.repository.acceptInvitation.mockResolvedValue(null);

      await expect(
        h.service.acceptInvitation({
          rawToken: 'expired-token',
          newPassword: 'NewPass@123',
        }),
      ).rejects.toMatchObject({ code: 'IAM.INVITATION_INVALID' });
    });
  });

  it('lists only the authenticated tenant with the requested filters', async () => {
    const h = harness();
    const page = {
      items: [staff],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    };
    h.repository.list.mockResolvedValue(page);

    await expect(
      h.service.list(admin, {
        limit: 20,
        search: 'staff',
        role: 'DISPATCHER',
        status: 'ACTIVE',
      }),
    ).resolves.toEqual(page);
    expect(h.repository.list).toHaveBeenCalledWith(admin.tenantId, {
      limit: 20,
      search: 'staff',
      role: 'DISPATCHER',
      status: 'ACTIVE',
    });
  });

  it('locks another staff account with the actor and tenant context', async () => {
    const h = harness();
    h.repository.changeStatus.mockResolvedValue({
      ...staff,
      status: 'LOCKED',
    });

    await expect(
      h.service.changeStatus(admin, staff.userId, 'LOCKED'),
    ).resolves.toMatchObject({ userId: staff.userId, status: 'LOCKED' });
    expect(h.repository.changeStatus).toHaveBeenCalledWith({
      tenantId: admin.tenantId,
      actorUserId: admin.userId,
      targetUserId: staff.userId,
      status: 'LOCKED',
      changedAt: now,
    });
  });

  it('rejects self-lock before creating any side effect', async () => {
    const h = harness();

    await expect(
      h.service.changeStatus(admin, admin.userId, 'LOCKED'),
    ).rejects.toMatchObject({ code: 'IAM.SELF_LOCK_FORBIDDEN' });
    expect(h.repository.changeStatus).not.toHaveBeenCalled();
  });

  it('returns a stable not-found error for a user outside the tenant', async () => {
    const h = harness();
    h.repository.changeStatus.mockResolvedValue(null);

    await expect(
      h.service.changeStatus(admin, staff.userId, 'ACTIVE'),
    ).rejects.toMatchObject({ code: 'IAM.STAFF_ACCOUNT_NOT_FOUND' });
  });

  it('rejects platform identities without querying tenant data', async () => {
    const h = harness();
    const platformAdmin = {
      ...admin,
      tenantId: null,
      roles: ['SUPER_ADMIN'] as const,
    };

    expect(() => h.service.list(platformAdmin, { limit: 20 })).toThrow(
      expect.objectContaining({ code: 'AUTH.FORBIDDEN' }),
    );
    expect(h.repository.list).not.toHaveBeenCalled();
  });
});
