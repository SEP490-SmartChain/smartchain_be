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

function harness() {
  const repository: jest.Mocked<StaffAccountRepository> = {
    list: jest.fn(),
    changeStatus: jest.fn(),
    create: jest.fn(),
    acceptInvitation: jest.fn(),
    count: jest.fn().mockResolvedValue(0),
    updateProfile: jest.fn(),
  };
  const config = new ConfigService({
    FRONTEND_URL: 'https://app.orca.test',
    STAFF_QUOTA_LIMIT: 50,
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

describe('StaffAccountService', () => {
  afterEach(() => jest.restoreAllMocks());

  describe('create', () => {
    it('creates staff account with the configured quota regardless of ambient configuration', async () => {
      jest.replaceProperty(process, 'env', {
        ...process.env,
        STAFF_QUOTA_LIMIT: '1',
      });
      const h = harness();
      h.repository.create.mockResolvedValue(staff);

      const result = await h.service.create(admin, {
        email: 'staff@example.test',
        fullName: 'Test Staff',
        roleCode: 'SELLER_STAFF',
      });

      expect(result).toEqual(staff);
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

  describe('updateProfile', () => {
    it.each([
      'ORCA_ADMIN',
      'OPS_DISPATCHER',
      'WAREHOUSE_MANAGER',
      'WAREHOUSE_STAFF',
      'ORCA_ACCOUNTANT',
    ] as const)('allows %s to save its own platform avatar', async (role) => {
      const h = harness();
      const actor: AuthPrincipal = {
        ...admin,
        tenantId: null,
        actorScope: 'PLATFORM',
        roles: [role],
      };
      const avatarUrl = `platform/users/${actor.userId}/avatars/avatar.webp`;
      h.repository.updateProfile.mockResolvedValue({
        ...staff,
        userId: actor.userId,
        avatarUrl,
        roles: [role],
      });

      await expect(
        h.service.updateProfile(actor, 'me', { avatarUrl }),
      ).resolves.toMatchObject({ avatarUrl });
      expect(h.repository.updateProfile).toHaveBeenCalledWith({
        tenantId: null,
        actorUserId: actor.userId,
        targetUserId: actor.userId,
        avatarUrl,
        updatedAt: now,
      });
      h.repository.updateProfile.mockClear();
      await expect(
        h.service.updateProfile(actor, staff.userId, { avatarUrl }),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
      await expect(
        h.service.updateProfile(actor, 'me', {
          avatarUrl: 'platform/users/other/avatars/avatar.webp',
        }),
      ).rejects.toMatchObject({ code: 'IAM.AVATAR_REFERENCE_INVALID' });
      expect(h.repository.updateProfile).not.toHaveBeenCalled();
    });

    it('updates fullName of another staff account when actor is SELLER_OWNER', async () => {
      const h = harness();
      const updatedStaff = { ...staff, fullName: 'Updated Name' };
      h.repository.updateProfile.mockResolvedValue(updatedStaff);

      const result = await h.service.updateProfile(admin, staff.userId, {
        fullName: 'Updated Name',
      });

      expect(result).toEqual(updatedStaff);
      expect(h.repository.updateProfile).toHaveBeenCalledWith({
        tenantId: admin.tenantId,
        actorUserId: admin.userId,
        targetUserId: staff.userId,
        fullName: 'Updated Name',
        updatedAt: now,
      });
    });

    it('updates phone and avatarUrl when actor is SELLER_OWNER', async () => {
      const h = harness();
      const updatedStaff = {
        ...staff,
        phone: '0901234567',
        avatarUrl: 'https://cdn.example.test/new-avatar.webp',
      };
      h.repository.updateProfile.mockResolvedValue(updatedStaff);

      const result = await h.service.updateProfile(admin, staff.userId, {
        phone: '0901234567',
        avatarUrl: 'https://cdn.example.test/new-avatar.webp',
      });

      expect(result).toEqual(updatedStaff);
      expect(h.repository.updateProfile).toHaveBeenCalledWith({
        tenantId: admin.tenantId,
        actorUserId: admin.userId,
        targetUserId: staff.userId,
        phone: '0901234567',
        avatarUrl: 'https://cdn.example.test/new-avatar.webp',
        updatedAt: now,
      });
    });

    it('accepts an avatar object owned by the target user', async () => {
      const h = harness();
      const avatarUrl = `tenants/${admin.tenantId}/users/${staff.userId}/avatars/avatar.webp`;
      h.repository.updateProfile.mockResolvedValue({ ...staff, avatarUrl });

      await h.service.updateProfile(admin, staff.userId, { avatarUrl });

      expect(h.repository.updateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ avatarUrl }),
      );
    });

    it('rejects an avatar object outside the target user scope', async () => {
      const h = harness();
      const avatarUrl = `tenants/${admin.tenantId}/users/another-user/avatars/avatar.webp`;

      await expect(
        h.service.updateProfile(admin, staff.userId, { avatarUrl }),
      ).rejects.toMatchObject({ code: 'IAM.AVATAR_REFERENCE_INVALID' });
      expect(h.repository.updateProfile).not.toHaveBeenCalled();
    });

    it('rejects non-HTTPS external avatar URLs', async () => {
      const h = harness();

      await expect(
        h.service.updateProfile(admin, staff.userId, {
          avatarUrl: 'http://cdn.example.test/avatar.webp',
        }),
      ).rejects.toMatchObject({ code: 'IAM.AVATAR_REFERENCE_INVALID' });
      expect(h.repository.updateProfile).not.toHaveBeenCalled();
    });

    it('allows self-update of fullName when userId is "me"', async () => {
      const h = harness();
      const dispatcherPrincipal: AuthPrincipal = {
        userId: staff.userId,
        tenantId: admin.tenantId,
        sessionId: '00000000-0000-4000-8000-000000000005',
        actorScope: 'TENANT',
        email: staff.email,
        fullName: staff.fullName,
        phone: null,
        avatarUrl: null,
        roles: ['DISPATCHER'],
        permissions: [],
      };
      const updatedSelf = { ...staff, fullName: 'New Dispatcher Name' };
      h.repository.updateProfile.mockResolvedValue(updatedSelf);

      const result = await h.service.updateProfile(dispatcherPrincipal, 'me', {
        fullName: 'New Dispatcher Name',
      });

      expect(result).toEqual(updatedSelf);
      expect(h.repository.updateProfile).toHaveBeenCalledWith({
        tenantId: admin.tenantId,
        actorUserId: staff.userId,
        targetUserId: staff.userId,
        fullName: 'New Dispatcher Name',
        updatedAt: now,
      });
    });

    it('allows self-update of fullName when targetUserId matches actor.userId', async () => {
      const h = harness();
      const dispatcherPrincipal: AuthPrincipal = {
        userId: staff.userId,
        tenantId: admin.tenantId,
        sessionId: '00000000-0000-4000-8000-000000000005',
        actorScope: 'TENANT',
        email: staff.email,
        fullName: staff.fullName,
        phone: null,
        avatarUrl: null,
        roles: ['DISPATCHER'],
        permissions: [],
      };
      const updatedSelf = { ...staff, fullName: 'New Dispatcher Name' };
      h.repository.updateProfile.mockResolvedValue(updatedSelf);

      const result = await h.service.updateProfile(
        dispatcherPrincipal,
        staff.userId,
        { fullName: 'New Dispatcher Name' },
      );

      expect(result).toEqual(updatedSelf);
      expect(h.repository.updateProfile).toHaveBeenCalledWith({
        tenantId: admin.tenantId,
        actorUserId: staff.userId,
        targetUserId: staff.userId,
        fullName: 'New Dispatcher Name',
        updatedAt: now,
      });
    });

    it('rejects non-admin attempting to update another staff member profile', async () => {
      const h = harness();
      const dispatcherPrincipal: AuthPrincipal = {
        userId: '00000000-0000-4000-8000-000000000099',
        tenantId: admin.tenantId,
        sessionId: '00000000-0000-4000-8000-000000000005',
        actorScope: 'TENANT',
        email: 'other@example.test',
        fullName: 'Other User',
        phone: null,
        avatarUrl: null,
        roles: ['DISPATCHER'],
        permissions: [],
      };

      await expect(
        h.service.updateProfile(dispatcherPrincipal, staff.userId, {
          fullName: 'Hacked Name',
        }),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
      expect(h.repository.updateProfile).not.toHaveBeenCalled();
    });

    it('returns stable not-found error when staff account does not exist in workspace', async () => {
      const h = harness();
      h.repository.updateProfile.mockResolvedValue(null);

      await expect(
        h.service.updateProfile(admin, staff.userId, {
          fullName: 'Non Existent',
        }),
      ).rejects.toMatchObject({ code: 'IAM.STAFF_ACCOUNT_NOT_FOUND' });
    });

    it('rejects platform identity without tenant workspace', async () => {
      const h = harness();
      const platformAdmin = {
        ...admin,
        tenantId: null,
        roles: ['SUPER_ADMIN'] as const,
      };

      await expect(
        h.service.updateProfile(platformAdmin, staff.userId, {
          fullName: 'Platform Edit',
        }),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
      expect(h.repository.updateProfile).not.toHaveBeenCalled();
    });
  });
});
