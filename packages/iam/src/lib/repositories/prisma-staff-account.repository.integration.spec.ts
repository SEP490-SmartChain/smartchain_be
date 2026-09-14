import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DbModule, PrismaService } from '@smartchain/db';
import { randomUUID, createHash } from 'node:crypto';

import { PrismaStaffAccountRepository } from './prisma-staff-account.repository';

jest.setTimeout(30000);

describe('PrismaStaffAccountRepository (Integration)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let repository: PrismaStaffAccountRepository;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [DbModule],
      providers: [PrismaStaffAccountRepository],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    repository = app.get(PrismaStaffAccountRepository);
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await app.close();
  });

  describe('acceptInvitation (Concurrency & RLS)', () => {
    it('should atomicially consume the token and block concurrent requests', async () => {
      // 1. Setup Tenant and PENDING User
      const tenantId = randomUUID();
      const userId = randomUUID();
      const rawToken = `${tenantId}.${randomUUID()}`;
      const tokenHash = createHash('sha256').update(rawToken).digest('hex');

      await prisma.tenant.create({
        data: {
          id: tenantId,
          slug: `slug-${randomUUID().slice(0, 6)}`,
          name: 'Test Tenant',
          status: 'ACTIVE',
        },
      });

      await prisma.user.create({
        data: {
          id: userId,
          tenantId,
          email: `test-${randomUUID()}@example.com`,
          fullName: 'Pending User',
          passwordHash: '',
          status: 'PENDING',
        },
      });

      await prisma.userToken.create({
        data: {
          userId,
          tenantId,
          type: 'INVITATION',
          tokenHash,
          expiresAt: new Date(Date.now() + 86400000),
        },
      });

      // 2. Simulate concurrent consume
      const acceptedAt = new Date();
      const newPasswordHash = 'new-hashed-password';

      const results = await Promise.allSettled([
        repository.acceptInvitation({
          rawToken,
          passwordHash: newPasswordHash,
          acceptedAt,
        }),
        repository.acceptInvitation({
          rawToken,
          passwordHash: newPasswordHash,
          acceptedAt,
        }),
        repository.acceptInvitation({
          rawToken,
          passwordHash: newPasswordHash,
          acceptedAt,
        }),
      ]);

      // 3. Verify exactly ONE succeeded
      const successes = results.filter(
        (r) => r.status === 'fulfilled' && r.value !== null,
      );
      const nulls = results.filter(
        (r) => r.status === 'fulfilled' && r.value === null,
      );

      expect(successes).toHaveLength(1);
      expect(nulls).toHaveLength(2);

      // 4. Verify DB state
      const dbUser = await prisma.user.findUnique({ where: { id: userId } });
      expect(dbUser?.status).toBe('ACTIVE');
      expect(dbUser?.passwordHash).toBe(newPasswordHash);
    });
  });
});
