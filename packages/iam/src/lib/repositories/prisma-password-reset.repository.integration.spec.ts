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

    describe('Scenario 1: Concurrent prepare with identical command', () => {
      it('ensures atomic idempotent creation: exactly one token and delivery record', async () => {
        const deliveryId = randomUUID();
        const requestedAtDate = new Date();
        const requestedAt = requestedAtDate.toISOString();
        const command = {
          version: 1 as const,
          deliveryId,
          requestId: `req-concurrent-${deliveryId.slice(0, 8)}`,
          requestedAt,
          selectorDigest: crypto.emailDigest(emailA),
          target: { userId: ids.userA, tenantId: ids.tenantA },
        };
        const token = crypto.issue(command);
        const tokenHash = crypto.hash(token);
        const expiresAt = new Date(requestedAtDate.getTime() + 900_000);
        const now = requestedAtDate;

        const [res1, res2] = await Promise.all([
          repo.prepare({ command, tokenHash, expiresAt, now }),
          repo.prepare({ command, tokenHash, expiresAt, now }),
        ]);

        expect(res1.outcome).toBe('ready');
        expect(res2.outcome).toBe('ready');

        const tokens = await ownerDb.userToken.findMany({
          where: { id: deliveryId },
        });
        expect(tokens).toHaveLength(1);
        expect(tokens[0]?.tokenHash).toBe(tokenHash);

        const deliveries = await ownerDb.passwordResetDelivery.findMany({
          where: { id: deliveryId },
        });
        expect(deliveries).toHaveLength(1);
        expect(deliveries[0]?.status).toBe('PENDING');
      });
    });

    describe('Scenario 2: Atomic rollback on failure', () => {
      it('ensures no partial userToken is committed if delivery insert fails', async () => {
        const deliveryId = randomUUID();
        const requestedAtDate = new Date();
        const requestedAt = requestedAtDate.toISOString();
        const command = {
          version: 1 as const,
          deliveryId,
          requestId: `req-rollback-${deliveryId.slice(0, 8)}`,
          requestedAt,
          selectorDigest: crypto.emailDigest(emailA),
          target: { userId: ids.userA, tenantId: ids.tenantA },
        };
        const token = crypto.issue(command);
        const tokenHash = crypto.hash(token);
        const expiresAt = new Date(requestedAtDate.getTime() + 900_000);
        const now = requestedAtDate;

        // Add a check constraint on password_reset_deliveries to fail the second step (delivery insert)
        // after userToken has already been inserted in the same transaction.
        await ownerDb.$executeRawUnsafe(
          `ALTER TABLE password_reset_deliveries ADD CONSTRAINT fail_delivery_check CHECK (id <> '${deliveryId}'::uuid)`,
        );

        try {
          await expect(
            repo.prepare({ command, tokenHash, expiresAt, now }),
          ).rejects.toThrow();

          // Invariant: rollback must ensure userToken is not committed
          const tokenRow = await ownerDb.userToken.findUnique({
            where: { id: deliveryId },
          });
          expect(tokenRow).toBeNull();

          const deliveryRow = await ownerDb.passwordResetDelivery.findUnique({
            where: { id: deliveryId },
          });
          expect(deliveryRow).toBeNull();
        } finally {
          await ownerDb.$executeRawUnsafe(
            `ALTER TABLE password_reset_deliveries DROP CONSTRAINT IF EXISTS fail_delivery_check`,
          );
        }
      });
    });

    describe('Scenario 3: Concurrent claim on same delivery', () => {
      it('awards lease to exactly one caller while other receives busy', async () => {
        const deliveryId = randomUUID();
        const requestedAtDate = new Date();
        const requestedAt = requestedAtDate.toISOString();
        const command = {
          version: 1 as const,
          deliveryId,
          requestId: `req-claim-${deliveryId.slice(0, 8)}`,
          requestedAt,
          selectorDigest: crypto.emailDigest(emailA),
          target: { userId: ids.userA, tenantId: ids.tenantA },
        };
        const token = crypto.issue(command);
        const tokenHash = crypto.hash(token);
        const expiresAt = new Date(requestedAtDate.getTime() + 900_000);
        const now = requestedAtDate;

        await repo.prepare({ command, tokenHash, expiresAt, now });

        const lease1 = randomUUID();
        const lease2 = randomUUID();

        const [claim1, claim2] = await Promise.all([
          repo.claim(
            { userId: ids.userA, tenantId: ids.tenantA },
            deliveryId,
            lease1,
          ),
          repo.claim(
            { userId: ids.userA, tenantId: ids.tenantA },
            deliveryId,
            lease2,
          ),
        ]);

        const results = [claim1, claim2];
        const claimed = results.filter((r) => r.status === 'claimed');
        const busy = results.filter((r) => r.status === 'busy');

        expect(claimed).toHaveLength(1);
        expect(busy).toHaveLength(1);
      });
    });

    describe('Scenario 4: Live lease prevents concurrent processing', () => {
      it('returns busy without modifying existing leaseId', async () => {
        const deliveryId = randomUUID();
        const requestedAtDate = new Date();
        const requestedAt = requestedAtDate.toISOString();
        const command = {
          version: 1 as const,
          deliveryId,
          requestId: `req-live-${deliveryId.slice(0, 8)}`,
          requestedAt,
          selectorDigest: crypto.emailDigest(emailA),
          target: { userId: ids.userA, tenantId: ids.tenantA },
        };
        const token = crypto.issue(command);
        const tokenHash = crypto.hash(token);
        const expiresAt = new Date(requestedAtDate.getTime() + 900_000);
        const now = requestedAtDate;

        await repo.prepare({ command, tokenHash, expiresAt, now });

        const activeLeaseId = randomUUID();
        const firstClaim = await repo.claim(
          { userId: ids.userA, tenantId: ids.tenantA },
          deliveryId,
          activeLeaseId,
        );
        expect(firstClaim).toEqual({
          status: 'claimed',
          leaseId: activeLeaseId,
        });

        const secondLeaseId = randomUUID();
        const secondClaim = await repo.claim(
          { userId: ids.userA, tenantId: ids.tenantA },
          deliveryId,
          secondLeaseId,
        );
        expect(secondClaim.status).toBe('busy');

        const deliveryInDb = await ownerDb.passwordResetDelivery.findUnique({
          where: { id: deliveryId },
        });
        expect(deliveryInDb?.leaseId).toBe(activeLeaseId);
      });
    });

    describe('Scenario 5: Expired lease takeover', () => {
      it('allows new claim when lease is expired but token remains valid', async () => {
        const deliveryId = randomUUID();
        const oldLeaseId = randomUUID();
        const requestedAtDate = new Date();
        const expiresAt = new Date(requestedAtDate.getTime() + 900_000);

        // Seed token valid for next 15 minutes
        await ownerDb.userToken.create({
          data: {
            id: deliveryId,
            tenantId: ids.tenantA,
            userId: ids.userA,
            type: 'PASSWORD_RESET',
            tokenHash: crypto.hash(`token-${deliveryId}`),
            expiresAt,
          },
        });

        // Seed delivery with expired lease (expired 30 seconds ago)
        await ownerDb.passwordResetDelivery.create({
          data: {
            id: deliveryId,
            tenantId: ids.tenantA,
            status: 'SENDING',
            leaseId: oldLeaseId,
            leaseExpiresAt: new Date(requestedAtDate.getTime() - 30_000),
          },
        });

        const newLeaseId = randomUUID();
        const claimResult = await repo.claim(
          { userId: ids.userA, tenantId: ids.tenantA },
          deliveryId,
          newLeaseId,
        );

        expect(claimResult).toEqual({ status: 'claimed', leaseId: newLeaseId });

        const deliveryInDb = await ownerDb.passwordResetDelivery.findUnique({
          where: { id: deliveryId },
        });
        expect(deliveryInDb?.status).toBe('SENDING');
        expect(deliveryInDb?.leaseId).toBe(newLeaseId);
      });
    });

    describe('Scenario 6: Stale lease CAS rejection', () => {
      it('rejects markSent, markSuppressed, recordFailure with old leaseId', async () => {
        const deliveryId = randomUUID();
        const activeLeaseId = randomUUID();
        const staleLeaseId = randomUUID();
        const requestedAtDate = new Date();
        const expiresAt = new Date(requestedAtDate.getTime() + 900_000);

        await ownerDb.userToken.create({
          data: {
            id: deliveryId,
            tenantId: ids.tenantA,
            userId: ids.userA,
            type: 'PASSWORD_RESET',
            tokenHash: crypto.hash(`token-${deliveryId}`),
            expiresAt,
          },
        });

        await ownerDb.passwordResetDelivery.create({
          data: {
            id: deliveryId,
            tenantId: ids.tenantA,
            status: 'SENDING',
            leaseId: activeLeaseId,
            leaseExpiresAt: new Date(requestedAtDate.getTime() + 100_000),
            failures: 0,
          },
        });

        const owner = { userId: ids.userA, tenantId: ids.tenantA };

        // Attempt CAS with stale lease
        expect(await repo.markSent(owner, deliveryId, staleLeaseId)).toBe(
          false,
        );
        expect(
          await repo.markSuppressed(owner, deliveryId, staleLeaseId, 'CODE'),
        ).toBe(false);
        expect(
          await repo.recordFailure(
            owner,
            deliveryId,
            staleLeaseId,
            'CODE',
            false,
          ),
        ).toBe(false);

        // Verify active lease and state unchanged
        const deliveryInDb = await ownerDb.passwordResetDelivery.findUnique({
          where: { id: deliveryId },
        });
        expect(deliveryInDb?.status).toBe('SENDING');
        expect(deliveryInDb?.leaseId).toBe(activeLeaseId);
        expect(deliveryInDb?.failures).toBe(0);
      });
    });

    describe('Scenario 7: Clock evaluated after row lock', () => {
      it('observes real elapsed time after lock wait rather than transaction-start time', async () => {
        const deliveryId = randomUUID();
        const leaseId = randomUUID();
        const requestedAtDate = new Date();
        const expiresAt = new Date(requestedAtDate.getTime() + 900_000);

        await ownerDb.userToken.create({
          data: {
            id: deliveryId,
            tenantId: ids.tenantA,
            userId: ids.userA,
            type: 'PASSWORD_RESET',
            tokenHash: crypto.hash(`token-${deliveryId}`),
            expiresAt,
          },
        });

        // Lease expires in 400ms
        await ownerDb.passwordResetDelivery.create({
          data: {
            id: deliveryId,
            tenantId: ids.tenantA,
            status: 'SENDING',
            leaseId,
            leaseExpiresAt: new Date(requestedAtDate.getTime() + 400),
          },
        });

        const owner = { userId: ids.userA, tenantId: ids.tenantA };

        let signalLockHeld!: () => void;
        const lockHeldPromise = new Promise<void>((resolve) => {
          signalLockHeld = resolve;
        });

        let signalReleaseLock!: () => void;
        const releaseLockPromise = new Promise<void>((resolve) => {
          signalReleaseLock = resolve;
        });

        // Connection A: locks row with FOR UPDATE
        const connectionAPromise = ownerDb.$transaction(
          async (tx) => {
            await tx.$queryRaw`
              SELECT id FROM password_reset_deliveries
              WHERE id = ${deliveryId}::uuid
              FOR UPDATE
            `;
            signalLockHeld();
            await releaseLockPromise;
          },
          { timeout: 10_000 },
        );

        // Wait until Connection A holds the row lock
        await lockHeldPromise;

        // Connection B: calls markSent BEFORE expiry (starts operation and waits on row lock)
        const connectionBPromise = repo.markSent(owner, deliveryId, leaseId);

        // Sleep 600ms so database clock exceeds leaseExpiresAt (+400ms) while Connection B is waiting
        await new Promise((resolve) => setTimeout(resolve, 600));

        // Release Connection A's lock
        signalReleaseLock();
        await connectionAPromise;

        // Connection B unblocks, evaluates clock_timestamp() AFTER row lock is acquired
        // Because clock_timestamp() > leaseExpiresAt, markSent must evaluate to false
        const sentResult = await connectionBPromise;
        expect(sentResult).toBe(false);
      });
    });

    describe('Scenario 8: Token expired transitions', () => {
      it('returns busy if live lease active, or suppresses if lease is stale/pending', async () => {
        const deliveryId = randomUUID();
        const requestedAtDate = new Date();
        const expiresAt = new Date(requestedAtDate.getTime() - 60_000); // Expired 1 min ago

        await ownerDb.userToken.create({
          data: {
            id: deliveryId,
            tenantId: ids.tenantA,
            userId: ids.userA,
            type: 'PASSWORD_RESET',
            tokenHash: crypto.hash(`token-${deliveryId}`),
            expiresAt,
          },
        });

        // Delivery in PENDING
        await ownerDb.passwordResetDelivery.create({
          data: {
            id: deliveryId,
            tenantId: ids.tenantA,
            status: 'PENDING',
          },
        });

        const owner = { userId: ids.userA, tenantId: ids.tenantA };
        const claimResult = await repo.claim(owner, deliveryId, randomUUID());

        expect(claimResult).toEqual({
          status: 'terminal',
          deliveryStatus: 'SUPPRESSED',
        });

        const deliveryInDb = await ownerDb.passwordResetDelivery.findUnique({
          where: { id: deliveryId },
        });
        expect(deliveryInDb?.status).toBe('SUPPRESSED');
        expect(deliveryInDb?.leaseId).toBeNull();
      });
    });

    describe('Scenario 9: Tenant isolation with PostgreSQL RLS', () => {
      it('prevents Tenant B from reading or modifying delivery belonging to Tenant A', async () => {
        const deliveryId = randomUUID();
        const leaseId = randomUUID();
        const requestedAtDate = new Date();
        const expiresAt = new Date(requestedAtDate.getTime() + 900_000);

        await ownerDb.userToken.create({
          data: {
            id: deliveryId,
            tenantId: ids.tenantA,
            userId: ids.userA,
            type: 'PASSWORD_RESET',
            tokenHash: crypto.hash(`token-${deliveryId}`),
            expiresAt,
          },
        });

        await ownerDb.passwordResetDelivery.create({
          data: {
            id: deliveryId,
            tenantId: ids.tenantA,
            status: 'SENDING',
            leaseId,
            leaseExpiresAt: new Date(requestedAtDate.getTime() + 100_000),
          },
        });

        // Tenant B caller attempts to access/modify Tenant A's delivery
        const intruderOwner = { userId: ids.userB, tenantId: ids.tenantB };

        const claimAttempt = await repo.claim(
          intruderOwner,
          deliveryId,
          randomUUID(),
        );
        expect(claimAttempt.status).toBe('conflict');

        const markSentAttempt = await repo.markSent(
          intruderOwner,
          deliveryId,
          leaseId,
        );
        expect(markSentAttempt).toBe(false);

        const stateAttempt = await repo.getDeliveryState(
          intruderOwner,
          deliveryId,
        );
        expect(stateAttempt).toBeNull();

        // Verify Tenant A's delivery was NOT mutated
        const deliveryInDb = await ownerDb.passwordResetDelivery.findUnique({
          where: { id: deliveryId },
        });
        expect(deliveryInDb?.status).toBe('SENDING');
        expect(deliveryInDb?.leaseId).toBe(leaseId);
      });
    });
  });
});
