import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@prisma/client';

import { PrismaService } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';
import { PrivateArtifactStorage } from '@orca/uploads';

import { CustomContractService } from './custom-contract.service';

const enabled = Boolean(
  process.env['BILLING_TEST_OWNER_URL'] && process.env['BILLING_TEST_APP_URL'],
);
function testUrl(name: string): string {
  const value = process.env[name];
  if (
    process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
    !value ||
    !new URL(value).pathname.endsWith('_test')
  )
    throw new Error(
      'Custom inquiry integration requires an explicit disposable *_test database.',
    );
  return value;
}

(enabled ? describe : describe.skip)(
  'Custom inquiries with restricted PostgreSQL and live seller grants',
  () => {
    let owner: PrismaClient, app: PrismaService, service: CustomContractService;
    const tenantIds = [randomUUID(), randomUUID()];
    const userIds = [randomUUID(), randomUUID()];
    const actor = (index = 0): AuthPrincipal => ({
      userId: userIds[index] ?? '',
      tenantId: tenantIds[index] ?? '',
      sessionId: randomUUID(),
      actorScope: 'TENANT',
      roles: ['SELLER_OWNER'],
      permissions: [],
      email: 'synthetic@example.test',
      fullName: 'Synthetic owner',
      phone: null,
      avatarUrl: null,
    });
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: testUrl('BILLING_TEST_OWNER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: testUrl('BILLING_TEST_APP_URL') } },
      });
      const [roleFlags] = await app.$queryRaw<
        { rolsuper: boolean; rolbypassrls: boolean }[]
      >`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
      expect(roleFlags).toEqual({ rolsuper: false, rolbypassrls: false });
      const role = await owner.role.upsert({
        where: { code: 'SELLER_OWNER' },
        create: { code: 'SELLER_OWNER', name: 'Seller Owner' },
        update: {},
      });
      for (let index = 0; index < tenantIds.length; index++) {
        const tenantId = tenantIds[index] ?? '',
          userId = userIds[index] ?? '';
        await owner.tenant.create({
          data: {
            id: tenantId,
            name: 'Synthetic subscription seller',
            slug: tenantId,
            status: 'ACTIVE',
          },
        });
        await owner.user.create({
          data: {
            id: userId,
            tenantId,
            email: `${userId}@example.test`,
            passwordHash: 'synthetic-fixture',
            fullName: 'Synthetic Owner',
            status: 'ACTIVE',
            emailVerifiedAt: new Date(),
          },
        });
        await owner.userRole.create({
          data: { tenantId, userId, roleId: role.id },
        });
      }
      service = new CustomContractService(app, {} as PrivateArtifactStorage);
    });
    afterAll(async () => {
      if (owner) {
        await owner.outboxEvent.deleteMany({
          where: { tenantId: { in: tenantIds } },
        });
        await owner.tenantSetting.deleteMany({
          where: { tenantId: { in: tenantIds } },
        });
        await owner.userRole.deleteMany({ where: { userId: { in: userIds } } });
        await owner.user.deleteMany({ where: { id: { in: userIds } } });
        await owner.tenant.deleteMany({ where: { id: { in: tenantIds } } });
        await owner.$disconnect();
      }
      await app?.$disconnect();
    });
    it('serializes fresh simultaneous requests, creates one inquiry/event and retains readable history', async () => {
      const inputs = [
        {
          operationKey: randomUUID(),
          message: 'Synthetic custom proposal one',
        },
        {
          operationKey: randomUUID(),
          message: 'Synthetic custom proposal two',
        },
      ];
      const results = await Promise.allSettled(
        inputs.map((input) => service.inquire(actor(), input)),
      );
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      const rejected = results.find((result) => result.status === 'rejected');
      expect(rejected).toMatchObject({
        status: 'rejected',
        reason: { code: 'COMMERCIAL.CUSTOM_INQUIRY_PENDING' },
      });
      const history = await service.inquiries(actor());
      expect(history.inquiries).toHaveLength(1);
      const saved = history.inquiries[0];
      expect(saved).toEqual({
        operationKey: expect.any(String),
        message: expect.stringMatching(/^Synthetic custom proposal/),
        submittedAt: expect.any(String),
      });
      const input = inputs.find(
        (input) => input.operationKey === saved?.operationKey,
      );
      if (!input) throw new Error('Winning inquiry not found.');
      await expect(service.inquire(actor(), input)).resolves.toEqual({
        operationKey: saved?.operationKey,
        submittedAt: saved?.submittedAt,
      });
      expect(
        await owner.outboxEvent.count({
          where: {
            tenantId: tenantIds[0],
            type: 'commercial.custom_inquiry_submitted',
          },
        }),
      ).toBe(1);
      expect(await service.inquiries(actor(1))).toEqual({ inquiries: [] });
      await expect(
        service.inquiries(actor(), tenantIds[1]),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.ADMIN_REQUIRED' });
    });
  },
);
