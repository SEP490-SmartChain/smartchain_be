import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

import { PrismaService } from '@orca/db';

import { reserveScheduledCollection } from './rate-collection-worker.module';

const disposable = process.env['ORCA_DISPOSABLE_DB'] === '1';

(disposable ? describe : describe.skip)(
  'scheduled reservation with PostgreSQL RLS',
  () => {
    it('commits one visible job for two concurrent reservations and a retry', async () => {
      const ownerUrl = process.env['AUTH_TEST_OWNER_URL'];
      const workerUrl = process.env['INVENTORY_TEST_WORKER_URL'];
      if (
        !ownerUrl ||
        !workerUrl ||
        [ownerUrl, workerUrl].some(
          (url) => !new URL(url).pathname.endsWith('_test'),
        )
      ) {
        throw new Error('Disposable PostgreSQL test URLs required');
      }
      const owner = new PrismaClient({ datasourceUrl: ownerUrl });
      const worker = new PrismaService({ datasourceUrl: workerUrl });
      try {
        const principal = await worker.$queryRaw<
          Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>
        >`SELECT rolname::text,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
        expect(principal).toEqual([
          { rolname: 'orca_worker_app', rolsuper: false, rolbypassrls: false },
        ]);
        const suffix = randomUUID();
        const warehouse = await owner.warehouse.create({
          data: {
            code: 'SCH-' + suffix,
            name: 'Schedule test',
            address: 'Synthetic',
            provinceCode: '01',
            wardCode: '001',
            latitude: 0,
            longitude: 0,
            dailyCapacity: 1,
          },
        });
        const carrier = await owner.carrier.create({
          data: { code: 'SCH-' + suffix, name: 'Schedule test' },
        });
        const account = await owner.carrierAccount.create({
          data: {
            warehouseId: warehouse.id,
            carrierId: carrier.id,
            environment: 'SANDBOX',
            authType: 'API_TOKEN',
            encryptedCredentials: {},
            maskedPreview: 'synthetic',
            pickupMapping: {},
            status: 'CONNECTED',
            keyVersion: 'TEST',
          },
        });
        const key = 'schedule:' + account.id + ':2026-11-29';
        const reserve = () =>
          reserveScheduledCollection(worker, account, key, 'a'.repeat(64));
        const [first, concurrent] = await Promise.all([reserve(), reserve()]);
        expect(first).toEqual({ id: expect.any(String), status: 'PENDING' });
        expect(concurrent).toEqual(first);
        await expect(reserve()).resolves.toEqual(first);
        await expect(
          owner.rateCollectionJob.count({
            where: {
              carrierAccountId: account.id,
              triggeredBy: 'SCHEDULE',
              idempotencyKey: key,
            },
          }),
        ).resolves.toBe(1);
      } finally {
        await Promise.all([worker.$disconnect(), owner.$disconnect()]);
      }
    }, 30000);
  },
);
