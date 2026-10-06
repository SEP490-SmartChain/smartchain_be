import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import type { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import type { Job } from 'bullmq';

import { PrismaService } from '@smartchain/db';

import { PasswordHasher } from '../adapters/password-hasher';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import {
  STAFF_INVITATION_JOB,
  type StaffInvitationJob,
} from '../domain/staff-invitation.types';
import { PrismaPasswordResetRepository } from '../repositories/prisma-password-reset.repository';
import type { EmailService } from '../services/email.service';
import { StaffInvitationProcessor } from './staff-invitation.processor';

jest.setTimeout(30000);

function requiredTestUrl(name: string): string {
  const value = process.env[name];
  if (!value || !new URL(value).pathname.endsWith('_test')) {
    throw new Error(`${name} must point to a dedicated *_test database`);
  }
  return value;
}

const hasDbEnv = Boolean(
  process.env['AUTH_TEST_OWNER_URL'] && process.env['AUTH_TEST_APP_URL'],
);

const describeIntegration = hasDbEnv ? describe : describe.skip;

/**
 * Contract of docs/ORCA-WORKER-PRINCIPAL.md §2: the worker process connects as `orca_worker_app`
 * with the exact table/column grants of migration 20261006000000. These specs run the real worker
 * code paths under that role, and prove the role cannot rewrite tables outside its allowlist even
 * with a valid-looking SYSTEM context (RLS does not guard the auth tables).
 */
describeIntegration('orca_worker_app privileges (real PostgreSQL)', () => {
  let ownerDb: PrismaClient;
  let workerDb: PrismaService;
  const workerPassword = `worker-${randomUUID()}`;
  const tenantId = randomUUID();
  const tenantUserId = randomUUID();
  const platformUserId = randomUUID();
  const inviteeId = randomUUID();
  const tenantUserEmail = `reset-${tenantUserId}@example.test`;
  const platformEmail = `platform-${platformUserId}@example.test`;
  const crypto = new PasswordResetCrypto({
    secret: 'ab'.repeat(32),
    webOrigin: 'http://localhost:4200',
  });
  const created: { tokenIds: string[] } = { tokenIds: [] };

  beforeAll(async () => {
    ownerDb = new PrismaClient({
      datasources: { db: { url: requiredTestUrl('AUTH_TEST_OWNER_URL') } },
    });
    // The migration creates the role NOLOGIN. Enable login only for this disposable test
    // database and restore it in afterAll.
    await ownerDb.$executeRawUnsafe(
      `ALTER ROLE orca_worker_app WITH LOGIN PASSWORD '${workerPassword}'`,
    );
    const workerUrl = new URL(requiredTestUrl('AUTH_TEST_OWNER_URL'));
    workerUrl.username = 'orca_worker_app';
    workerUrl.password = workerPassword;
    workerDb = new PrismaService({
      datasources: { db: { url: workerUrl.toString() } },
    });

    await ownerDb.tenant.create({
      data: {
        id: tenantId,
        slug: `worker-${tenantId}`,
        name: 'Worker Tenant',
        status: 'ACTIVE',
      },
    });
    await ownerDb.user.createMany({
      data: [
        {
          id: tenantUserId,
          tenantId,
          email: tenantUserEmail,
          fullName: 'Reset User',
          passwordHash: 'hash',
          status: 'ACTIVE',
        },
        {
          id: inviteeId,
          tenantId,
          email: `invitee-${inviteeId}@example.test`,
          fullName: 'Invited Staff',
          passwordHash: '',
          status: 'PENDING',
        },
      ],
    });
    await ownerDb.platformUser.create({
      data: {
        id: platformUserId,
        email: platformEmail,
        passwordHash: 'hash',
        fullName: 'Platform Reset',
        status: 'ACTIVE',
      },
    });
  });

  afterAll(async () => {
    if (ownerDb) {
      await ownerDb.userToken.deleteMany({
        where: {
          OR: [
            { tenantId },
            { platformUserId },
            { id: { in: created.tokenIds } },
          ],
        },
      });
      await ownerDb.user.deleteMany({ where: { tenantId } });
      await ownerDb.platformUser.deleteMany({ where: { id: platformUserId } });
      await ownerDb.tenant.deleteMany({ where: { id: tenantId } });
      await ownerDb.$executeRawUnsafe(
        'ALTER ROLE orca_worker_app WITH NOLOGIN PASSWORD NULL',
      );
      await ownerDb.$disconnect();
    }
    if (workerDb) await workerDb.$disconnect();
  });

  describe('worker flows keep working under the least-privilege grants', () => {
    const repository = () =>
      new PrismaPasswordResetRepository(workerDb, crypto, new PasswordHasher());

    it('issues a password-reset token for a seller user', async () => {
      const deliveryId = randomUUID();
      created.tokenIds.push(deliveryId);

      const result = await repository().createResetToken({
        owner: { userId: tenantUserId, tenantId },
        deliveryId,
        tokenHash: 'a'.repeat(64),
        expiresAt: new Date(Date.now() + 3_600_000),
        selectorDigest: crypto.emailDigest(tenantUserEmail),
      });

      expect(result).toEqual({ outcome: 'created', email: tenantUserEmail });
      await expect(
        ownerDb.userToken.findUniqueOrThrow({ where: { id: deliveryId } }),
      ).resolves.toMatchObject({
        tenantId,
        userId: tenantUserId,
        type: 'PASSWORD_RESET',
      });
    });

    it('issues a password-reset token for a platform user without reading password_hash', async () => {
      const deliveryId = randomUUID();
      created.tokenIds.push(deliveryId);

      const result = await repository().createResetToken({
        owner: { userId: platformUserId, tenantId: null },
        deliveryId,
        tokenHash: 'b'.repeat(64),
        expiresAt: new Date(Date.now() + 3_600_000),
        selectorDigest: crypto.emailDigest(platformEmail),
      });

      expect(result).toEqual({ outcome: 'created', email: platformEmail });
      await expect(
        ownerDb.userToken.findUniqueOrThrow({ where: { id: deliveryId } }),
      ).resolves.toMatchObject({ platformUserId, type: 'PASSWORD_RESET' });
    });

    it('delivers a staff invitation and clears the raw token afterwards', async () => {
      await ownerDb.userToken.create({
        data: {
          userId: inviteeId,
          tenantId,
          type: 'INVITATION',
          tokenHash: randomUUID().replaceAll('-', '').repeat(2),
          expiresAt: new Date(Date.now() + 86_400_000),
          rawToken: 'raw-invitation-token',
        },
      });
      const sendInvitationEmail = jest.fn().mockResolvedValue(undefined);
      const processor = new StaffInvitationProcessor(
        { sendInvitationEmail } as unknown as EmailService,
        workerDb,
        {
          get: (_key: string, fallback: string) => fallback,
        } as unknown as ConfigService,
      );
      const job = {
        id: 'job-1',
        name: STAFF_INVITATION_JOB,
        data: {
          version: 1,
          jobId: randomUUID(),
          tenantId,
          userId: inviteeId,
        } satisfies StaffInvitationJob,
      } as unknown as Job<StaffInvitationJob>;

      await processor.process(job);

      expect(sendInvitationEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          inviteUrl: expect.stringContaining('raw-invitation-token'),
        }),
      );
      const token = await ownerDb.userToken.findFirstOrThrow({
        where: { userId: inviteeId, type: 'INVITATION' },
      });
      expect(token.rawToken).toBeNull();
    });
  });

  describe('worker cannot write outside its allowlist even with a valid SYSTEM context', () => {
    it('cannot update a platform user (Admin account takeover)', async () => {
      await expect(
        workerDb.withSystemJobContext(
          'iam_outbox_audit',
          'outbox.update',
          (tx) =>
            tx.platformUser.update({
              where: { id: platformUserId },
              data: { status: 'LOCKED' },
            }),
        ),
      ).rejects.toThrow(/permission denied|42501/);

      await expect(
        ownerDb.platformUser.findUniqueOrThrow({
          where: { id: platformUserId },
          select: { status: true },
        }),
      ).resolves.toEqual({ status: 'ACTIVE' });
    });

    it('cannot insert a platform role grant', async () => {
      const role = await ownerDb.role.upsert({
        where: { code: 'ORCA_ADMIN' },
        create: { code: 'ORCA_ADMIN', name: 'ORCA Admin' },
        update: {},
      });

      await expect(
        workerDb.withSystemJobContext(
          'iam_outbox_audit',
          'outbox.update',
          (tx) =>
            tx.platformUserRole.create({
              data: { platformUserId, roleId: role.id },
            }),
        ),
      ).rejects.toThrow(/permission denied|42501/);

      await expect(
        ownerDb.platformUserRole.count({ where: { platformUserId } }),
      ).resolves.toBe(0);
    });

    it('cannot update a seller user or read platform password hashes', async () => {
      await expect(
        workerDb.withSystemJobContext(
          'iam_outbox_audit',
          'outbox.update',
          (tx) =>
            tx.user.update({
              where: { id: tenantUserId },
              data: { status: 'LOCKED' },
            }),
        ),
      ).rejects.toThrow(/permission denied|42501/);

      await expect(
        workerDb.platformUser.findUnique({
          where: { id: platformUserId },
        }),
      ).rejects.toThrow(/permission denied|42501/);
    });
  });
});
