import type { Warehouse } from '../domain/warehouse.types';
import { WarehouseRepository } from '../repositories/warehouse.repository';
import { WarehouseService } from './warehouse.service';

const admin = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  sessionId: '00000000-0000-4000-8000-000000000003',
  email: 'admin@example.test',
  fullName: 'Tenant Admin',
  roles: ['SELLER_OWNER'],
  permissions: [],
};

const warehouse: Warehouse = {
  id: 'w-0001',
  tenantId: admin.tenantId!,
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
    create: jest.fn(),
    list: jest.fn(),
    findById: jest.fn(),
    update: jest.fn(),
    setStatus: jest.fn(),
  };
  return {
    repository,
    service: new WarehouseService(repository),
  };
}

const mockCreateContext = {
  actorScope: 'TENANT' as const,
  sellerUserId: admin.userId,
  tenantId: admin.tenantId,
  action: 'warehouse.create' as const,
};

const mockUpdateContext = {
  actorScope: 'TENANT' as const,
  sellerUserId: admin.userId,
  tenantId: admin.tenantId,
  warehouseId: 'w-0001',
  action: 'warehouse.update' as const,
};

describe('WarehouseService', () => {
  describe('create', () => {
    it('creates a warehouse', async () => {
      const h = harness();
      h.repository.create.mockResolvedValue(warehouse);

      const dto = {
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
        admin.tenantId,
        dto,
        mockCreateContext,
      );

      expect(result).toEqual(warehouse);
      expect(h.repository.create).toHaveBeenCalledWith(
        {
          tenantId: admin.tenantId,
          ...dto,
        },
        mockCreateContext,
      );
    });
  });

  describe('update', () => {
    it('updates a warehouse', async () => {
      const h = harness();
      h.repository.update.mockResolvedValue(warehouse);

      const dto = { name: 'Updated' };
      const result = await h.service.update(
        admin.tenantId,
        'w-0001',
        dto,
        mockUpdateContext,
      );

      expect(result).toEqual(warehouse);
      expect(h.repository.update).toHaveBeenCalledWith(
        {
          tenantId: admin.tenantId,
          id: 'w-0001',
          ...dto,
        },
        mockUpdateContext,
      );
    });

    it('rejects with WAREHOUSE.NOT_FOUND if warehouse does not exist', async () => {
      const h = harness();
      h.repository.update.mockResolvedValue(null);

      await expect(
        h.service.update(
          admin.tenantId,
          'w-9999',
          { name: 'Updated' },
          mockUpdateContext,
        ),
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

      const result = await h.service.setStatus(
        admin.tenantId,
        'w-0001',
        { status: 'INACTIVE' },
        mockUpdateContext,
      );

      expect(result).toMatchObject({ status: 'INACTIVE' });
      expect(h.repository.setStatus).toHaveBeenCalledWith(
        {
          tenantId: admin.tenantId,
          id: 'w-0001',
          status: 'INACTIVE',
        },
        mockUpdateContext,
      );
    });
  });
});
