import { Prisma } from '@prisma/client';
import type { OrcaPlatformRlsContext, PrismaService } from '@orca/db';

import { CarrierCatalogWriteRepository } from './carrier-catalog-write.repository';

const context: OrcaPlatformRlsContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000000-0000-4000-8000-000000000001',
  action: 'carrier.read',
};
const carrierId = '00000000-0000-4000-8000-0000000000c1';
const serviceId = '00000000-0000-4000-8000-0000000000e1';
const zoneId = '00000000-0000-4000-8000-0000000000f1';
const stamp = new Date('2026-01-01T00:00:00.000Z');

const carrierRow = (over: Record<string, unknown> = {}) => ({
  id: carrierId,
  code: 'GHN',
  name: 'GHN',
  isActive: true,
  updatedAt: stamp,
  ...over,
});
const serviceRow = (over: Record<string, unknown> = {}) => ({
  id: serviceId,
  carrierId,
  code: 'STANDARD',
  name: 'Standard',
  transportMode: 'ROAD',
  volumetricDivisor: 5000,
  maxWeightG: null,
  maxLengthCm: null,
  maxWidthCm: null,
  maxHeightCm: null,
  maxDimensionSumCm: null,
  isActive: true,
  createdAt: stamp,
  updatedAt: stamp,
  ...over,
});
const zoneRow = (over: Record<string, unknown> = {}) => ({
  id: zoneId,
  carrierId,
  fromProvince: '01',
  toProvince: '79',
  zone: 'INTER_REGION',
  etaDays: 3,
  createdAt: stamp,
  updatedAt: stamp,
  ...over,
});

function build() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: carrierId }]),
    carrier: {
      create: jest.fn(),
      update: jest.fn(),
      findUniqueOrThrow: jest.fn().mockResolvedValue(carrierRow()),
    },
    carrierService: {
      create: jest.fn(),
      update: jest.fn(),
      findFirst: jest.fn(),
    },
    carrierZone: {
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    carrierRateCard: { count: jest.fn().mockResolvedValue(0) },
    adminDivision: { findMany: jest.fn() },
  };
  const prisma = {
    withOrcaContext: jest.fn(
      (_ctx: unknown, work: (t: typeof tx) => Promise<unknown>) => work(tx),
    ),
  };
  const repository = new CarrierCatalogWriteRepository(
    prisma as unknown as PrismaService,
  );
  return { repository, tx, prisma };
}

const uniqueViolation = () =>
  new Prisma.PrismaClientKnownRequestError('unique', {
    code: 'P2002',
    clientVersion: 'test',
  });

describe('CarrierCatalogWriteRepository', () => {
  describe('createCarrier', () => {
    it('creates the carrier inactive by default so dispatch cannot pick it before activation', async () => {
      const { repository, tx, prisma } = build();
      tx.carrier.create.mockResolvedValue(carrierRow({ isActive: false }));

      const created = await repository.createCarrier(context, {
        code: 'GHN',
        name: 'GHN',
      });

      expect(tx.carrier.create).toHaveBeenCalledWith({
        data: {
          code: 'GHN',
          name: 'GHN',
          isActive: false,
          monthlyPurchaseVolumeCount: 0,
        },
      });
      expect(created.isActive).toBe(false);
      expect(prisma.withOrcaContext).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'carrier.create' }),
        expect.any(Function),
      );
    });

    it('rejects with CATALOG.CARRIER_CODE_DUPLICATE when the code exists', async () => {
      const { repository, tx } = build();
      tx.carrier.create.mockRejectedValue(uniqueViolation());

      await expect(
        repository.createCarrier(context, { code: 'GHN', name: 'GHN' }),
      ).rejects.toMatchObject({
        code: 'CATALOG.CARRIER_CODE_DUPLICATE',
        category: 'CONFLICT',
      });
    });
  });

  describe('createCarrier explicit activation', () => {
    it('honours isActive=true when the admin asks for it', async () => {
      const { repository, tx } = build();
      tx.carrier.create.mockResolvedValue(carrierRow());

      await repository.createCarrier(context, {
        code: 'GHN',
        name: 'GHN',
        isActive: true,
      });

      expect(tx.carrier.create).toHaveBeenCalledWith({
        data: {
          code: 'GHN',
          name: 'GHN',
          isActive: true,
          monthlyPurchaseVolumeCount: 0,
        },
      });
    });
  });

  describe('updateCarrier', () => {
    it('updates when expectedUpdatedAt matches', async () => {
      const { repository, tx } = build();
      tx.carrier.update.mockResolvedValue(carrierRow({ isActive: false }));

      const result = await repository.updateCarrier(context, carrierId, {
        isActive: false,
        expectedUpdatedAt: stamp.toISOString(),
      });

      expect(tx.carrier.update).toHaveBeenCalledWith({
        where: { id: carrierId },
        data: { isActive: false },
      });
      expect(result.before.isActive).toBe(true);
      expect(result.after.isActive).toBe(false);
    });

    it('rejects with CATALOG.CARRIER_STALE_UPDATE and writes nothing when stale', async () => {
      const { repository, tx } = build();

      await expect(
        repository.updateCarrier(context, carrierId, {
          name: 'New',
          expectedUpdatedAt: '2026-01-02T00:00:00.000Z',
        }),
      ).rejects.toMatchObject({ code: 'CATALOG.CARRIER_STALE_UPDATE' });
      expect(tx.carrier.update).not.toHaveBeenCalled();
    });

    it('rejects with CATALOG.CARRIER_NOT_FOUND when the carrier row is missing', async () => {
      const { repository, tx } = build();
      tx.$queryRaw.mockResolvedValue([]);

      await expect(
        repository.updateCarrier(context, carrierId, {
          name: 'New',
          expectedUpdatedAt: stamp.toISOString(),
        }),
      ).rejects.toMatchObject({ code: 'CATALOG.CARRIER_NOT_FOUND' });
    });
  });

  describe('services', () => {
    const input = {
      code: 'STANDARD',
      name: 'Standard',
      transportMode: 'ROAD' as const,
      volumetricDivisor: 5000,
    };

    it('creates an active service with null limits by default', async () => {
      const { repository, tx } = build();
      tx.carrierService.create.mockResolvedValue(serviceRow());

      await repository.createService(context, carrierId, input);

      expect(tx.carrierService.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          carrierId,
          isActive: true,
          maxWeightG: null,
          maxDimensionSumCm: null,
        }),
      });
    });

    it('rejects with CATALOG.SERVICE_INVALID_LIMITS before touching the database', async () => {
      const { repository, prisma } = build();

      await expect(
        repository.createService(context, carrierId, {
          ...input,
          maxLengthCm: 200,
          maxDimensionSumCm: 100,
        }),
      ).rejects.toMatchObject({ code: 'CATALOG.SERVICE_INVALID_LIMITS' });
      expect(prisma.withOrcaContext).not.toHaveBeenCalled();
    });

    it('rejects with CATALOG.SERVICE_CODE_DUPLICATE on a repeated code', async () => {
      const { repository, tx } = build();
      tx.carrierService.create.mockRejectedValue(uniqueViolation());

      await expect(
        repository.createService(context, carrierId, input),
      ).rejects.toMatchObject({ code: 'CATALOG.SERVICE_CODE_DUPLICATE' });
    });

    it('rejects with CATALOG.SERVICE_IN_USE when changing the divisor under rate cards', async () => {
      const { repository, tx } = build();
      tx.carrierService.findFirst.mockResolvedValue(serviceRow());
      tx.carrierRateCard.count.mockResolvedValue(2);

      await expect(
        repository.updateService(context, carrierId, serviceId, {
          volumetricDivisor: 6000,
          expectedUpdatedAt: stamp.toISOString(),
        }),
      ).rejects.toMatchObject({ code: 'CATALOG.SERVICE_IN_USE' });
      expect(tx.carrierService.update).not.toHaveBeenCalled();
    });

    it('toggles isActive even when rate cards exist', async () => {
      const { repository, tx } = build();
      tx.carrierService.findFirst.mockResolvedValue(serviceRow());
      tx.carrierRateCard.count.mockResolvedValue(2);
      tx.carrierService.update.mockResolvedValue(
        serviceRow({ isActive: false }),
      );

      const result = await repository.updateService(
        context,
        carrierId,
        serviceId,
        { isActive: false, expectedUpdatedAt: stamp.toISOString() },
      );

      expect(result.after.isActive).toBe(false);
      expect(tx.carrierRateCard.count).not.toHaveBeenCalled();
    });

    it('clears a limit when null is sent and keeps untouched limits', async () => {
      const { repository, tx } = build();
      tx.carrierService.findFirst.mockResolvedValue(
        serviceRow({ maxWeightG: 20000 }),
      );
      tx.carrierService.update.mockResolvedValue(serviceRow());

      await repository.updateService(context, carrierId, serviceId, {
        maxLengthCm: null,
        expectedUpdatedAt: stamp.toISOString(),
      });

      expect(tx.carrierService.update).toHaveBeenCalledWith({
        where: { id: serviceId },
        data: expect.objectContaining({ maxWeightG: 20000, maxLengthCm: null }),
      });
    });

    it('rejects with CATALOG.SERVICE_NOT_FOUND for a service of another carrier', async () => {
      const { repository, tx } = build();
      tx.carrierService.findFirst.mockResolvedValue(null);

      await expect(
        repository.updateService(context, carrierId, serviceId, {
          isActive: false,
          expectedUpdatedAt: stamp.toISOString(),
        }),
      ).rejects.toMatchObject({ code: 'CATALOG.SERVICE_NOT_FOUND' });
      expect(tx.carrierService.findFirst).toHaveBeenCalledWith({
        where: { id: serviceId, carrierId, deletedAt: null },
      });
    });
  });

  describe('zones', () => {
    const input = {
      fromProvince: '01',
      toProvince: '79',
      zone: 'INTER_REGION',
      etaDays: 3,
    };

    it('creates a route when both provinces exist', async () => {
      const { repository, tx } = build();
      tx.adminDivision.findMany.mockResolvedValue([
        { code: '01' },
        { code: '79' },
      ]);
      tx.carrierZone.create.mockResolvedValue(zoneRow());

      const created = await repository.createZone(context, carrierId, input);

      expect(created.zone).toBe('INTER_REGION');
      expect(tx.adminDivision.findMany).toHaveBeenCalledWith({
        where: { code: { in: ['01', '79'] }, type: 'PROVINCE' },
        select: { code: true },
      });
    });

    it('rejects with CATALOG.PROVINCE_NOT_FOUND and creates nothing for an unknown province', async () => {
      const { repository, tx } = build();
      tx.adminDivision.findMany.mockResolvedValue([{ code: '01' }]);

      await expect(
        repository.createZone(context, carrierId, input),
      ).rejects.toMatchObject({
        code: 'CATALOG.PROVINCE_NOT_FOUND',
        details: { codes: ['79'] },
      });
      expect(tx.carrierZone.create).not.toHaveBeenCalled();
    });

    it('rejects with CATALOG.ZONE_ROUTE_DUPLICATE when the route exists', async () => {
      const { repository, tx } = build();
      tx.adminDivision.findMany.mockResolvedValue([
        { code: '01' },
        { code: '79' },
      ]);
      tx.carrierZone.create.mockRejectedValue(uniqueViolation());

      await expect(
        repository.createZone(context, carrierId, input),
      ).rejects.toMatchObject({ code: 'CATALOG.ZONE_ROUTE_DUPLICATE' });
    });

    it('rejects renaming the last route of a code that rate cards use', async () => {
      const { repository, tx } = build();
      tx.carrierZone.findFirst.mockResolvedValue(zoneRow());
      tx.carrierZone.count.mockResolvedValue(0);
      tx.carrierRateCard.count.mockResolvedValue(1);

      await expect(
        repository.updateZone(context, carrierId, zoneId, {
          zone: 'OTHER',
          expectedUpdatedAt: stamp.toISOString(),
        }),
      ).rejects.toMatchObject({ code: 'CATALOG.ZONE_IN_USE' });
      expect(tx.carrierZone.update).not.toHaveBeenCalled();
    });

    it('allows renaming when another route still defines the old code', async () => {
      const { repository, tx } = build();
      tx.carrierZone.findFirst.mockResolvedValue(zoneRow());
      tx.carrierZone.count.mockResolvedValue(1);
      tx.carrierRateCard.count.mockResolvedValue(1);
      tx.carrierZone.update.mockResolvedValue(zoneRow({ zone: 'OTHER' }));

      const result = await repository.updateZone(context, carrierId, zoneId, {
        zone: 'OTHER',
        expectedUpdatedAt: stamp.toISOString(),
      });

      expect(result.after.zone).toBe('OTHER');
    });

    it('updates ETA without checking rate cards', async () => {
      const { repository, tx } = build();
      tx.carrierZone.findFirst.mockResolvedValue(zoneRow());
      tx.carrierZone.update.mockResolvedValue(zoneRow({ etaDays: 5 }));

      await repository.updateZone(context, carrierId, zoneId, {
        etaDays: 5,
        expectedUpdatedAt: stamp.toISOString(),
      });

      expect(tx.carrierRateCard.count).not.toHaveBeenCalled();
    });

    it('rejects a stale zone update with CATALOG.ZONE_STALE_UPDATE', async () => {
      const { repository, tx } = build();
      tx.carrierZone.findFirst.mockResolvedValue(zoneRow());

      await expect(
        repository.updateZone(context, carrierId, zoneId, {
          etaDays: 5,
          expectedUpdatedAt: '2025-12-31T00:00:00.000Z',
        }),
      ).rejects.toMatchObject({ code: 'CATALOG.ZONE_STALE_UPDATE' });
    });

    it('deletes a route that no rate card depends on', async () => {
      const { repository, tx, prisma } = build();
      tx.carrierZone.findFirst.mockResolvedValue(zoneRow());

      await repository.deleteZone(context, carrierId, zoneId);

      expect(tx.carrierZone.delete).toHaveBeenCalledWith({
        where: { id: zoneId },
      });
      expect(prisma.withOrcaContext).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'carrier.delete' }),
        expect.any(Function),
      );
    });

    it('rejects deleting the last route of a code used by rate cards', async () => {
      const { repository, tx } = build();
      tx.carrierZone.findFirst.mockResolvedValue(zoneRow());
      tx.carrierRateCard.count.mockResolvedValue(3);

      await expect(
        repository.deleteZone(context, carrierId, zoneId),
      ).rejects.toMatchObject({
        code: 'CATALOG.ZONE_IN_USE',
        details: { zone: 'INTER_REGION' },
      });
      expect(tx.carrierZone.delete).not.toHaveBeenCalled();
    });

    it('rejects with CATALOG.ZONE_NOT_FOUND for a route of another carrier', async () => {
      const { repository, tx } = build();
      tx.carrierZone.findFirst.mockResolvedValue(null);

      await expect(
        repository.deleteZone(context, carrierId, zoneId),
      ).rejects.toMatchObject({ code: 'CATALOG.ZONE_NOT_FOUND' });
      expect(tx.carrierZone.findFirst).toHaveBeenCalledWith({
        where: { id: zoneId, carrierId },
      });
    });
  });
});
