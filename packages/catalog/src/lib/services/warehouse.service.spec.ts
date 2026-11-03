import type { Warehouse } from '../domain/warehouse.types';
import { WarehouseRepository } from '../repositories/warehouse.repository';
import { WarehouseService } from './warehouse.service';

const admin = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  sessionId: '00000000-0000-4000-8000-000000000003',
  email: 'admin@example.test',
  fullName: 'Tenant Admin',
  roles: ['TENANT_ADMIN'],
  permissions: [],
};

const context = {
  actorScope: 'PLATFORM',
  platformUserId: admin.userId,
  action: 'warehouse.update',
} as const;

const warehouse: Warehouse = {
  region: 'SOUTH',
  timeZone: 'Asia/Ho_Chi_Minh',
  cutoffMinute: 840,
  operatingStartMinute: 480,
  operatingEndMinute: 1080,
  version: 1,
  id: 'w-0001',
  tenantId: null,
  code: 'WH01',
  name: 'Main Warehouse',
  address: '123 Main St',
  provinceCode: 'P01',
  districtCode: 'D01',
  wardCode: 'W01',
  latitude: 10.0,
  longitude: 106.0,
  dailyCapacity: 100,
  priority: 1,
  status: 'ACTIVE',
  contactName: null,
  contactPhone: null,
  contactEmail: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

function harness() {
  const repository: jest.Mocked<WarehouseRepository> = {
    calendar: jest.fn(),
    outstanding: jest.fn(),
    downtime: jest.fn(),
    schedule: jest.fn(),
    create: jest.fn(),
    list: jest.fn(),
    findById: jest.fn(),
    update: jest.fn(),
    setStatus: jest.fn(),
  };
  const divisions = { assertAddress: jest.fn().mockResolvedValue(undefined) };
  return {
    repository,
    divisions,
    service: new WarehouseService(repository, divisions as never),
  };
}

describe('WarehouseService', () => {
  describe('address validation', () => {
    it('validates the province/ward pair before creating', async () => {
      const h = harness();
      h.divisions.assertAddress.mockRejectedValue(new Error('invalid'));
      await expect(
        h.service.create(
          { ...context, action: 'warehouse.create' } as never,
          { ...warehouse } as never,
        ),
      ).rejects.toThrow('invalid');
      expect(h.repository.create).not.toHaveBeenCalled();
    });
    it('hours-only update does not touch the legacy address', async () => {
      const h = harness();
      h.repository.update.mockResolvedValue(warehouse);
      await h.service.update(context as never, 'id', {
        cutoffMinute: 840,
      } as never);
      expect(h.divisions.assertAddress).not.toHaveBeenCalled();
    });
    it('rejects a half address change', async () => {
      const h = harness();
      await expect(
        h.service.update(context as never, 'id', {
          provinceCode: '01',
        } as never),
      ).rejects.toMatchObject({ code: 'WAREHOUSE.INVALID_ADDRESS_DIVISION' });
      expect(h.repository.update).not.toHaveBeenCalled();
    });
  });
  describe('create', () => {
    it('creates a warehouse', async () => {
      const h = harness();
      h.repository.create.mockResolvedValue(warehouse);

      const dto = {
        region: 'SOUTH' as const,
        code: 'WH01',
        name: 'Main Warehouse',
        address: '123 Main St',
        provinceCode: 'P01',
        districtCode: 'D01',
        wardCode: 'W01',
        latitude: 10.0,
        longitude: 106.0,
        dailyCapacity: 100,
      };

      const result = await h.service.create(
        { ...context, action: 'warehouse.create' },
        dto,
      );

      expect(result).toEqual(warehouse);
      expect(h.repository.create).toHaveBeenCalledWith(
        { ...context, action: 'warehouse.create' },
        dto,
      );
    });
  });

  describe('update', () => {
    it('updates a warehouse', async () => {
      const h = harness();
      h.repository.update.mockResolvedValue(warehouse);

      const dto = { name: 'Updated', expectedVersion: 1 };
      const result = await h.service.update(context, 'w-0001', dto);

      expect(result).toEqual(warehouse);
      expect(h.repository.update).toHaveBeenCalledWith(context, {
        id: 'w-0001',
        ...dto,
      });
    });

    it('rejects with WAREHOUSE.NOT_FOUND if warehouse does not exist', async () => {
      const h = harness();
      h.repository.update.mockResolvedValue(null);

      await expect(
        h.service.update(context, 'w-9999', {
          name: 'Updated',
          expectedVersion: 1,
        }),
      ).rejects.toMatchObject({ code: 'WAREHOUSE.NOT_FOUND' });
    });
  });

  describe('setStatus', () => {
    it('changes warehouse status', async () => {
      const h = harness();
      h.repository.setStatus.mockResolvedValue({
        ...warehouse,
        status: 'INACTIVE',
      });

      const result = await h.service.setStatus(context, 'w-0001', {
        status: 'INACTIVE',
        reason: 'Maintenance',
        expectedVersion: 1,
      });

      expect(result).toMatchObject({ status: 'INACTIVE' });
      expect(h.repository.setStatus).toHaveBeenCalledWith(context, {
        id: 'w-0001',
        status: 'INACTIVE',
        reason: 'Maintenance',
        expectedVersion: 1,
      });
    });
  });
});
