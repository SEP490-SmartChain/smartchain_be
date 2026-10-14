import { Logger } from '@nestjs/common';
import type { OrcaPlatformRlsContext } from '@smartchain/db';

import type { CarrierCatalogWriteRepository } from '../repositories/carrier-catalog-write.repository';
import { CarrierCatalogAdminService } from './carrier-catalog-admin.service';
import type { CarrierManagementService } from './carrier-management.service';

const context: OrcaPlatformRlsContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000000-0000-4000-8000-000000000001',
  action: 'carrier.read',
};
const id = '00000000-0000-4000-8000-0000000000c1';
const stamp = '2026-01-01T00:00:00.000Z';

function build() {
  const repository = {
    createCarrier: jest.fn(),
    updateCarrier: jest.fn(),
    updateService: jest.fn(),
    deleteZone: jest.fn(),
    createZone: jest.fn(),
  };
  const carriers = { getCarrierById: jest.fn() };
  const service = new CarrierCatalogAdminService(
    repository as unknown as CarrierCatalogWriteRepository,
    carriers as unknown as CarrierManagementService,
  );
  const audit = jest
    .spyOn(Logger.prototype, 'log')
    .mockImplementation(() => undefined);
  return { service, repository, carriers, audit };
}

afterEach(() => jest.restoreAllMocks());

describe('CarrierCatalogAdminService', () => {
  it('audits the actor with before/after and returns the fresh detail on update', async () => {
    const { service, repository, carriers, audit } = build();
    const before = { id, name: 'Old', isActive: true };
    const after = { id, name: 'Old', isActive: false };
    repository.updateCarrier.mockResolvedValue({ before, after });
    carriers.getCarrierById.mockResolvedValue({ id, isActive: false });

    const result = await service.updateCarrier(context, id, {
      isActive: false,
      expectedUpdatedAt: stamp,
    });

    expect(result).toEqual({ id, isActive: false });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        audit: true,
        user_id: context.platformUserId,
        action: 'carrier.updated',
        entity_id: id,
        before,
        after,
      }),
    );
  });

  it('rejects with CATALOG.EMPTY_UPDATE and skips the repository when only expectedUpdatedAt is sent', async () => {
    const { service, repository, audit } = build();

    await expect(
      service.updateService(context, id, id, { expectedUpdatedAt: stamp }),
    ).rejects.toMatchObject({ code: 'CATALOG.EMPTY_UPDATE' });
    expect(repository.updateService).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('does not audit when the repository rejects', async () => {
    const { service, repository, audit } = build();
    repository.createZone.mockRejectedValue(new Error('conflict'));

    await expect(
      service.createZone(context, id, {
        fromProvince: '01',
        toProvince: '79',
        zone: 'Z1',
        etaDays: 2,
      }),
    ).rejects.toThrow('conflict');
    expect(audit).not.toHaveBeenCalled();
  });

  it('audits a deleted zone route with a null after-state and returns null', async () => {
    const { service, repository, audit } = build();
    repository.deleteZone.mockResolvedValue({ before: { id, zone: 'Z1' } });

    const result = await service.deleteZone(context, id, id);

    expect(result).toBeNull();
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'carrier_zone.deleted',
        before: { id, zone: 'Z1' },
        after: null,
      }),
    );
  });

  it('creates a carrier then reads back the detail by the created id', async () => {
    const { service, repository, carriers } = build();
    repository.createCarrier.mockResolvedValue({
      id,
      code: 'ABC',
      name: 'Abc',
      isActive: false,
    });
    carriers.getCarrierById.mockResolvedValue({ id });

    await service.createCarrier(context, { code: 'ABC', name: 'Abc' });

    expect(carriers.getCarrierById).toHaveBeenCalledWith(id);
  });
});
