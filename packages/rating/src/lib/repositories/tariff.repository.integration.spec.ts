import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaService, type OrcaPlatformRlsContext } from '@orca/db';
import { RatingCatalogueService } from '@orca/catalog';
import { TariffRepository } from './tariff.repository';

// Real restricted-role transactions and fixture setup can exceed Jest's 5s default.
jest.setTimeout(30000);

const enabled =
  process.env['ORCA_DISPOSABLE_DB'] === '1' &&
  !!process.env['RATING_TEST_OWNER_URL'] &&
  !!process.env['RATING_TEST_APP_URL'];
function testUrl(key: string): string {
  const value = process.env[key];
  if (!value || !new URL(value).pathname.endsWith('_test'))
    throw new Error('Tariff integration requires a dedicated *_test database.');
  return value;
}

(enabled ? describe : describe.skip)(
  'Tariff draft replacement with real PostgreSQL RLS',
  () => {
    let owner: PrismaClient;
    let app: PrismaService;
    let repository: TariffRepository;
    const adminId = randomUUID(),
      accountantId = randomUUID(),
      staffId = randomUUID();
    const carrierId = randomUUID(),
      serviceId = randomUUID();
    const policy = {
      version: 1 as const,
      divisor: 6000,
      roundingGram: 500,
      returnFeeVnd: '5000',
      declaredValuePpm: 0,
    };
    const band = {
      minWeightG: 0,
      maxWeightG: 20000,
      includedWeightG: 3000,
      stepWeightG: 500,
      basePriceVnd: '22000',
      stepPriceVnd: '2500',
    };
    const context = (platformUserId: string): OrcaPlatformRlsContext => ({
      actorScope: 'PLATFORM',
      platformUserId,
      action: 'carrier_purchase.update',
    });
    const purchase = () => ({
      carrierId,
      serviceId,
      zone: 'INTRA_PROVINCE',
      effectiveFrom: '2026-10-19T14:39:00.000Z',
      effectiveTo: null,
      volumeTierMin: 0,
      volumeTierMax: null,
      policy,
      bands: [band],
    });
    const seller = () => ({
      code: `TEST_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
      versionNo: 1,
      effectiveFrom: '2026-10-19T14:39:00.000Z',
      effectiveTo: null,
      referenceSource: 'Synthetic list',
      bands: [
        {
          ...band,
          direction: 'OUTBOUND' as const,
          laneCode: 'INTRA_PROVINCE',
          policy,
          referenceBaseVnd: '30000',
          referenceStepVnd: '5000',
        },
      ],
    });
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: testUrl('RATING_TEST_OWNER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: testUrl('RATING_TEST_APP_URL') } },
      });
      repository = new TariffRepository(app, new RatingCatalogueService(app));
      const privileges = await app.$queryRaw<
        Array<{ rolsuper: boolean; rolbypassrls: boolean }>
      >`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user`;
      expect(privileges).toEqual([{ rolsuper: false, rolbypassrls: false }]);
      for (const [id, code] of [
        [adminId, 'ORCA_ADMIN'],
        [accountantId, 'ORCA_ACCOUNTANT'],
        [staffId, 'WAREHOUSE_STAFF'],
      ] as const) {
        await owner.platformUser.create({
          data: {
            id,
            email: `${id}@test.invalid`,
            passwordHash: 'synthetic',
            fullName: code,
            status: 'ACTIVE',
          },
        });
        const role = await owner.role.findFirstOrThrow({
          where: { code, deletedAt: null },
        });
        await owner.platformUserRole.create({
          data: { platformUserId: id, roleId: role.id },
        });
      }
      await owner.carrier.create({
        data: {
          id: carrierId,
          code: `T_${randomUUID().slice(0, 8)}`,
          name: 'Synthetic carrier',
          isActive: true,
        },
      });
      await owner.carrierService.create({
        data: {
          id: serviceId,
          carrierId,
          code: 'ROAD',
          name: 'Synthetic road',
          transportMode: 'ROAD',
          volumetricDivisor: 6000,
          isActive: true,
        },
      });
      await owner.carrierZone.create({
        data: {
          carrierId,
          fromProvince: 'TEST',
          toProvince: 'TEST',
          zone: 'INTRA_PROVINCE',
          etaDays: 1,
        },
      });
    });
    afterAll(async () => {
      await app?.$disconnect();
      await owner?.$disconnect();
    });

    it.each([
      ['Admin', adminId],
      ['Accountant', accountantId],
    ])(
      'lets %s replace purchase bands and change the effective date atomically',
      async (_, actorId) => {
        const input = purchase();
        const created = await repository.writePurchase(context(actorId), input);
        const updated = await repository.writePurchase(
          context(actorId),
          {
            ...input,
            effectiveFrom: '2026-10-19T07:39:00.000Z',
            bands: [
              { ...band, maxWeightG: 1000, includedWeightG: 1000 },
              { ...band, minWeightG: 1000 },
            ],
          },
          created.id,
          created.version,
        );
        expect(updated.version).toBe(2);
        expect(updated.effectiveFrom).toBe('2026-10-19T07:39:00.000Z');
        expect(updated.bands).toHaveLength(2);
        expect(
          await owner.carrierRateCard.count({ where: { groupId: created.id } }),
        ).toBe(2);
        expect(updated.bands.some((b) => b.id === created.bands[0]?.id)).toBe(
          false,
        );
        await expect(
          repository.writePurchase(context(actorId), input, created.id, 1),
        ).rejects.toMatchObject({ code: 'RATING.STALE_OR_PUBLISHED' });
        expect(
          await owner.carrierRateCard.count({ where: { groupId: created.id } }),
        ).toBe(2);
        expect(
          await owner.outboxEvent.count({
            where: { aggregateId: created.id, type: 'tariff.audit' },
          }),
        ).toBe(2);
      },
    );
    it.each([
      ['Admin', adminId],
      ['Accountant', accountantId],
    ])(
      'lets %s replace seller tariff lines without accumulating old bands',
      async (_, actorId) => {
        const input = seller();
        const created = await repository.writeSeller(
          { ...context(actorId), action: 'tariff.update' },
          input,
        );
        const updated = await repository.writeSeller(
          { ...context(actorId), action: 'tariff.update' },
          {
            ...input,
            effectiveFrom: '2026-10-19T07:39:00.000Z',
            bands: [
              {
                ...band,
                direction: 'OUTBOUND' as const,
                laneCode: 'INTRA_PROVINCE',
                policy,
                referenceBaseVnd: '30000',
                referenceStepVnd: '5000',
                basePriceVnd: '21000',
              },
            ],
          },
          created.id,
          created.version,
        );
        expect(updated.version).toBe(2);
        expect(updated.bands).toHaveLength(1);
        expect(updated.bands[0]?.basePriceVnd).toBe('21000');
        expect(
          await owner.sellerFreightTariffLine.count({
            where: { tariffVersionId: created.id },
          }),
        ).toBe(1);
        const published = await repository.publishSeller(
          { ...context(actorId), action: 'tariff.update' },
          created.id,
          updated.version,
        );
        expect(published.status).toBe('PUBLISHED');
        await expect(
          repository.writeSeller(
            { ...context(actorId), action: 'tariff.update' },
            input,
            created.id,
            published.version,
          ),
        ).rejects.toMatchObject({ code: 'RATING.STALE_OR_PUBLISHED' });
        expect(
          await owner.sellerFreightTariffLine.count({
            where: { tariffVersionId: created.id },
          }),
        ).toBe(1);
      },
    );
    it('does not authorize warehouse staff to write purchase or seller tariffs', async () => {
      await expect(
        repository.writePurchase(context(staffId), purchase()),
      ).rejects.toBeDefined();
      await expect(
        repository.writeSeller(context(staffId), seller()),
      ).rejects.toBeDefined();
    });
  },
);
