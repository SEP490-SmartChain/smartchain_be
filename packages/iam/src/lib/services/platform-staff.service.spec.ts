import type { AuthClock } from '../adapters/auth-clock';
import type { AuthPrincipal, AuthRole } from '../domain/auth.types';
import type { PlatformStaffRepository } from '../repositories/platform-staff.repository';
import { PlatformStaffService } from './platform-staff.service';

const admin: AuthPrincipal = {
  userId: 'admin',
  tenantId: null,
  actorScope: 'PLATFORM',
  roles: ['ORCA_ADMIN'],
  warehouseIds: [],
  permissions: [],
  email: 'admin@example.test',
  fullName: 'Admin',
  phone: null,
  avatarUrl: null,
  sessionId: 'session',
};
describe('PlatformStaffService', () => {
  const now = new Date('2026-10-06T00:00:00Z');
  let repository: jest.Mocked<
    Pick<PlatformStaffRepository, 'list' | 'warehouseOptions' | 'replace'>
  >;
  let service: PlatformStaffService;
  beforeEach(() => {
    repository = {
      list: jest.fn(),
      warehouseOptions: jest.fn(),
      replace: jest.fn(),
    };
    service = new PlatformStaffService(
      repository as unknown as PlatformStaffRepository,
      { now: () => now } as AuthClock,
    );
  });
  it('passes an empty replacement to revoke all assignments for an admin', () => {
    service.replace(admin, 'staff', { warehouseIds: [] });
    expect(repository.replace).toHaveBeenCalledWith(admin, 'staff', [], now);
  });
  it.each<AuthRole>([
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'SELLER_STAFF',
    'SUPER_ADMIN',
  ])('denies assignment for %s without persistence', (role) => {
    const actor = { ...admin, roles: [role] };
    expect(() => service.replace(actor, 'staff', { warehouseIds: [] })).toThrow(
      expect.objectContaining({ code: 'AUTH.FORBIDDEN' }),
    );
    expect(repository.replace).not.toHaveBeenCalled();
    expect(() => service.list(actor, { limit: 20, cursor: undefined })).toThrow(
      expect.objectContaining({ code: 'AUTH.FORBIDDEN' }),
    );
  });
  it('denies mixed scope roles even with ORCA_ADMIN', () => {
    expect(() =>
      service.replace(
        { ...admin, roles: ['ORCA_ADMIN', 'SELLER_OWNER'] },
        'staff',
        { warehouseIds: [] },
      ),
    ).toThrow(expect.objectContaining({ code: 'AUTH.FORBIDDEN' }));
    expect(repository.replace).not.toHaveBeenCalled();
  });
});
