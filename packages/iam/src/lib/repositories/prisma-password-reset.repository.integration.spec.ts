import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@prisma/client';
import { PrismaService } from '@smartchain/db';

import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import type { PasswordResetConfig } from '../config/password-reset.config';
import { PrismaPasswordResetRepository } from './prisma-password-reset.repository';

function requiredTestUrl(name: string): string {
  const value = process.env[name];
  if (!value || !new URL(value).pathname.endsWith('_test')) {
    throw new Error(`${name} must point to a dedicated *_test database`);
  }
  return value;
}

describe('PrismaPasswordResetRepository with PostgreSQL RLS', () => {
  const isEnabled = Boolean(
    process.env['AUTH_TEST_OWNER_URL'] && process.env['AUTH_TEST_APP_URL'],
  );

  const conditionalDescribe = isEnabled ? describe : describe.skip;

  conditionalDescribe('when test DB is configured', () => {
    let ownerDb: PrismaClient;
    let appDb: PrismaService;
    let repo: PrismaPasswordResetRepository;
    let crypto: PasswordResetCrypto;

    const testConfig: PasswordResetConfig = {
      secret: 'c'.repeat(64),
      webOrigin: 'https://app.example.test',
    };

    const ids = {
      tenantA: randomUUID(),
      tenantB: randomUUID(),
      userA: randomUUID(),
      userB: randomUUID(),
      deletedUser: randomUUID(),
      platformUser: randomUUID(),
    };

    const emailA = `reset-${ids.userA}@example.test`;
    const emailB = `reset-${ids.userB}@example.test`;
    const deletedEmail = `deleted-${ids.deletedUser}@example.test`;
    const platformEmail = `platform-${ids.platformUser}@example.test`;

    beforeAll(async () => {
      ownerDb = new PrismaClient({
        datasources: { db: { url: requiredTestUrl('AUTH_TEST_OWNER_URL') } },
      });
      appDb = new PrismaService({
        datasources: { db: { url: requiredTestUrl('AUTH_TEST_APP_URL') } },
      });
      crypto = new PasswordResetCrypto(testConfig);
      repo = new PrismaPasswordResetRepository(appDb, crypto);

      // Seed tenants
      await ownerDb.tenant.createMany({
        data: [
          {
            id: ids.tenantA,
            name: 'Tenant A',
            slug: `tenant-a-${ids.tenantA}`,
          },
          {
            id: ids.tenantB,
            name: 'Tenant B',
            slug: `tenant-b-${ids.tenantB}`,
          },
        ],
      });

      // Seed users
      await ownerDb.user.createMany({
        data: [
          {
            id: ids.userA,
            tenantId: ids.tenantA,
            email: emailA,
            passwordHash: 'hashed-pw-123',
            fullName: 'User A',
          },
          {
            id: ids.userB,
            tenantId: ids.tenantB,
            email: emailB,
            passwordHash: 'hashed-pw-456',
            fullName: 'User B',
          },
          {
            id: ids.deletedUser,
            tenantId: ids.tenantA,
            email: deletedEmail,
            passwordHash: 'hashed-pw-del',
            fullName: 'Deleted User',
            deletedAt: new Date(),
          },
        ],
      });

      // Seed platform user
      await ownerDb.platformUser.create({
        data: {
          id: ids.platformUser,
          email: platformEmail,
          passwordHash: 'hashed-pw-platform',
          fullName: 'Platform Admin',
        },
      });
    });

    afterAll(async () => {
      // Clean up fixture data
      await ownerDb.passwordResetDelivery.deleteMany({
        where: { tenantId: { in: [ids.tenantA, ids.tenantB] } },
      });
      await ownerDb.outboxEvent.deleteMany({
        where: { tenantId: { in: [ids.tenantA, ids.tenantB] } },
      });
      await ownerDb.userToken.deleteMany({
        where: { tenantId: { in: [ids.tenantA, ids.tenantB] } },
      });
      await ownerDb.user.deleteMany({
        where: { id: { in: [ids.userA, ids.userB, ids.deletedUser] } },
      });
      await ownerDb.platformUser.deleteMany({
        where: { id: ids.platformUser },
      });
      await ownerDb.tenant.deleteMany({
        where: { id: { in: [ids.tenantA, ids.tenantB] } },
      });

      await ownerDb.$disconnect();
      await appDb.$disconnect();
    });

    describe('findTarget', () => {
      it('returns target owner for active tenant user with transaction-local context', async () => {
        const target = await repo.findTarget(emailA);
        expect(target).toEqual({
          userId: ids.userA,
          tenantId: ids.tenantA,
        });
      });

      it('returns null for unknown email', async () => {
        const target = await repo.findTarget('nonexistent@example.test');
        expect(target).toBeNull();
      });

      it('returns null for deleted user', async () => {
        const target = await repo.findTarget(deletedEmail);
        expect(target).toBeNull();
      });

      it('returns null for platform user (tenant-only feature)', async () => {
        const target = await repo.findTarget(platformEmail);
        expect(target).toBeNull();
      });
    });

    describe('prepare and delivery lifecycle', () => {
      const deliveryId = randomUUID();
      const leaseId = randomUUID();
      const requestId = 'integration-req-1';
      const requestedAt = new Date().toISOString();
      const expiresAt = new Date(Date.now() + 900_000);
      const now = new Date();

      it('atomically creates userToken and passwordResetDelivery with advisory lock without creating outboxEvent', async () => {
        const command = {
          version: 1 as const,
          deliveryId,
          requestId,
          requestedAt,
          selectorDigest: crypto.emailDigest(emailA),
          target: { userId: ids.userA, tenantId: ids.tenantA },
        };
        const token = crypto.issue(command);
        const tokenHash = crypto.hash(token);

        const prepared = await repo.prepare({
          command,
          tokenHash,
          expiresAt,
          now,
        });

        expect(prepared.outcome).toBe('ready');

        // Verify delivery record created with PENDING
        const delivery = await ownerDb.passwordResetDelivery.findUnique({
          where: { id: deliveryId },
        });
        expect(delivery).not.toBeNull();
        expect(delivery?.status).toBe('PENDING');
        expect(delivery?.failures).toBe(0);

        // Verify zero reset outbox events created
        const outbox = await ownerDb.outboxEvent.findUnique({
          where: { id: deliveryId },
        });
        expect(outbox).toBeNull();

        // Claim delivery
        const claimed = await repo.claim(
          { userId: ids.userA, tenantId: ids.tenantA },
          deliveryId,
          leaseId,
          new Date(),
        );
        expect(claimed).toBe(true);

        const claimedDelivery = await ownerDb.passwordResetDelivery.findUnique({
          where: { id: deliveryId },
        });
        expect(claimedDelivery?.status).toBe('SENDING');
        expect(claimedDelivery?.leaseId).toBe(leaseId);

        // Mark sent
        const sent = await repo.markSent(
          { userId: ids.userA, tenantId: ids.tenantA },
          deliveryId,
          leaseId,
          new Date(),
        );
        expect(sent).toBe(true);

        const updatedDelivery = await ownerDb.passwordResetDelivery.findUnique({
          where: { id: deliveryId },
        });
        expect(updatedDelivery?.status).toBe('SENT');
        expect(updatedDelivery?.sentAt).not.toBeNull();
        expect(updatedDelivery?.leaseId).toBeNull();

        // Check userToken is unchanged (password, usedAt untouched)
        const userToken = await ownerDb.userToken.findFirst({
          where: { tokenHash },
        });
        expect(userToken?.usedAt).toBeNull();
      });
    });
  });
});
