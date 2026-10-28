import 'reflect-metadata';
import { Prisma } from '@prisma/client';

import { ApplicationError } from '@orca/shared';

import {
  type OrcaRlsContext,
  validateOrcaRlsContext,
} from './orca-rls-context';
import { PrismaService } from './prisma.service';

const SELLER_USER_ID = '0198f495-4f8d-7c30-a86d-9217e1301b33';
const PLATFORM_USER_ID = '0198f495-73cc-7ab3-8c8a-c5de6940f110';
const TENANT_ID = '0198f495-8dcf-730d-a011-87daf63a8dcc';
const WAREHOUSE_ID = '0198f495-a93e-7807-bb8c-4747e7025917';

describe('OrcaRlsContext & PrismaService', () => {
  describe('validateOrcaRlsContext', () => {
    it.each([
      { sellerUserId: 42 },
      { sellerUserId: 'not-a-uuid' },
      { tenantId: 'not-a-uuid' },
      { warehouseId: '' },
      { warehouseId: 42 },
      { platformUserId: '' },
      { systemJob: 'iam_outbox_audit' },
      { jobId: 'stale-worker-job' },
    ])('fails closed for malformed or mixed metadata %j', (patch) => {
      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'TENANT',
          sellerUserId: SELLER_USER_ID,
          tenantId: TENANT_ID,
          action: 'inventory.read',
          ...patch,
        } as unknown as OrcaRlsContext),
      ).toThrow(expect.objectContaining({ code: 'AUTH.INVALID_RLS_CONTEXT' }));
    });
    it('throws when context is missing', () => {
      expect(() =>
        validateOrcaRlsContext(null as unknown as OrcaRlsContext),
      ).toThrow(ApplicationError);
    });

    it('throws when actorScope is invalid', () => {
      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'INVALID' as unknown as 'TENANT',
          sellerUserId: SELLER_USER_ID,
          tenantId: TENANT_ID,
          action: 'inventory.read',
        } as unknown as OrcaRlsContext),
      ).toThrow(ApplicationError);
    });

    it('throws when TENANT scope is missing sellerUserId', () => {
      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'TENANT',
          tenantId: TENANT_ID,
          action: 'inventory.read',
        } as unknown as OrcaRlsContext),
      ).toThrow(ApplicationError);
    });

    it('throws when TENANT scope is missing tenantId', () => {
      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'TENANT',
          sellerUserId: SELLER_USER_ID,
          action: 'inventory.read',
        } as unknown as OrcaRlsContext),
      ).toThrow(ApplicationError);
    });

    it('throws when TENANT scope contains platformUserId', () => {
      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'TENANT',
          sellerUserId: SELLER_USER_ID,
          platformUserId: PLATFORM_USER_ID,
          tenantId: TENANT_ID,
          action: 'inventory.read',
        } as unknown as OrcaRlsContext),
      ).toThrow(ApplicationError);
    });

    it('throws when PLATFORM scope is missing platformUserId', () => {
      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'PLATFORM',
          action: 'warehouse.create',
        } as unknown as OrcaRlsContext),
      ).toThrow(ApplicationError);
    });

    it('throws when PLATFORM scope contains sellerUserId', () => {
      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'PLATFORM',
          platformUserId: PLATFORM_USER_ID,
          sellerUserId: SELLER_USER_ID,
          action: 'warehouse.create',
        } as unknown as OrcaRlsContext),
      ).toThrow(ApplicationError);
    });

    it('throws when SYSTEM scope is missing systemJob', () => {
      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'SYSTEM',
          systemJob: '',
          action: 'outbox.read',
        } as unknown as OrcaRlsContext),
      ).toThrow(ApplicationError);
    });

    it('throws when SYSTEM scope contains sellerUserId, platformUserId, or warehouseId', () => {
      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'SYSTEM',
          systemJob: 'iam_outbox_audit',
          sellerUserId: SELLER_USER_ID,
          action: 'outbox.read',
        } as unknown as OrcaRlsContext),
      ).toThrow(ApplicationError);

      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'SYSTEM',
          systemJob: 'iam_outbox_audit',
          platformUserId: PLATFORM_USER_ID,
          action: 'outbox.read',
        } as unknown as OrcaRlsContext),
      ).toThrow(ApplicationError);

      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'SYSTEM',
          systemJob: 'iam_outbox_audit',
          warehouseId: WAREHOUSE_ID,
          action: 'outbox.read',
        } as unknown as OrcaRlsContext),
      ).toThrow(ApplicationError);
    });

    it('throws when action is missing or has invalid format', () => {
      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'PLATFORM',
          platformUserId: PLATFORM_USER_ID,
          action: 'invalid_action' as unknown as 'warehouse.read',
        } as unknown as OrcaRlsContext),
      ).toThrow(ApplicationError);

      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'PLATFORM',
          platformUserId: PLATFORM_USER_ID,
          action: 'warehouse.invalid_op' as unknown as 'warehouse.read',
        } as unknown as OrcaRlsContext),
      ).toThrow(ApplicationError);
    });

    it('accepts valid TENANT, PLATFORM, and SYSTEM contexts', () => {
      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'TENANT',
          sellerUserId: SELLER_USER_ID,
          tenantId: TENANT_ID,
          action: 'inventory.read',
        }),
      ).not.toThrow();

      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'PLATFORM',
          platformUserId: PLATFORM_USER_ID,
          warehouseId: WAREHOUSE_ID,
          action: 'warehouse.update',
        }),
      ).not.toThrow();

      expect(() =>
        validateOrcaRlsContext({
          actorScope: 'SYSTEM',
          systemJob: 'iam_outbox_audit',
          tenantId: TENANT_ID,
          action: 'outbox.update',
        }),
      ).not.toThrow();
    });
  });

  describe('PrismaService datasource selection', () => {
    const originalProcessType = process.env['ORCA_PROCESS_TYPE'];
    const originalWorkerUrl = process.env['WORKER_DATABASE_URL'];

    const restore = (key: string, value: string | undefined) => {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    };

    afterEach(() => {
      restore('ORCA_PROCESS_TYPE', originalProcessType);
      restore('WORKER_DATABASE_URL', originalWorkerUrl);
    });

    it('fails at construction when worker has no WORKER_DATABASE_URL', () => {
      process.env['ORCA_PROCESS_TYPE'] = 'worker';
      delete process.env['WORKER_DATABASE_URL'];

      expect(() => new PrismaService()).toThrow(/WORKER_DATABASE_URL/);

      process.env['WORKER_DATABASE_URL'] = '   ';
      expect(() => new PrismaService()).toThrow(/WORKER_DATABASE_URL/);
    });

    it('constructs the worker client when WORKER_DATABASE_URL is set', () => {
      process.env['ORCA_PROCESS_TYPE'] = 'worker';
      process.env['WORKER_DATABASE_URL'] =
        'postgresql://orca_worker_app:secret@localhost:5432/orca?schema=public';

      expect(() => new PrismaService()).not.toThrow();
    });

    it.each(['api', undefined])(
      'does not require WORKER_DATABASE_URL when ORCA_PROCESS_TYPE=%s',
      (processType) => {
        restore('ORCA_PROCESS_TYPE', processType);
        delete process.env['WORKER_DATABASE_URL'];

        expect(() => new PrismaService()).not.toThrow();
      },
    );
  });

  describe('PrismaService.withOrcaContext & withSystemJobContext', () => {
    let prismaService: PrismaService;
    let mockTx: { $queryRaw: jest.Mock };

    beforeEach(() => {
      prismaService = new PrismaService();
      mockTx = {
        $queryRaw: jest.fn().mockResolvedValue([]),
      };
      jest.spyOn(prismaService, '$transaction').mockImplementation((async (
        callback: (tx: unknown) => Promise<unknown>,
      ) => {
        return callback(mockTx);
      }) as unknown as typeof prismaService.$transaction);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('reports an expired transaction as a temporary dependency failure without replaying work', async () => {
      const cause = new Prisma.PrismaClientKnownRequestError(
        'expired transaction',
        {
          code: 'P2028',
          clientVersion: '6.12.0',
        },
      );
      jest.spyOn(prismaService, '$transaction').mockRejectedValueOnce(cause);
      await expect(
        prismaService.withOrcaContext(
          {
            actorScope: 'PLATFORM',
            platformUserId: PLATFORM_USER_ID,
            warehouseId: WAREHOUSE_ID,
            action: 'inventory.update',
          },
          async () => 'written',
        ),
      ).rejects.toMatchObject({
        code: 'DATABASE.TRANSACTION_UNAVAILABLE',
        category: 'DEPENDENCY_UNAVAILABLE',
        retryable: true,
        cause,
      });
      expect(prismaService.$transaction).toHaveBeenCalledTimes(1);
    });

    it('does not reclassify an integrity violation as a temporary database failure', async () => {
      const cause = new Prisma.PrismaClientKnownRequestError(
        'unique constraint',
        {
          code: 'P2002',
          clientVersion: '6.12.0',
        },
      );
      jest.spyOn(prismaService, '$transaction').mockRejectedValueOnce(cause);
      await expect(
        prismaService.withPlatformUser(PLATFORM_USER_ID, async () => 'result'),
      ).rejects.toBe(cause);
    });

    it('rejects without opening transaction if context is invalid', async () => {
      await expect(
        prismaService.withOrcaContext(
          {
            actorScope: 'TENANT',
            action: 'inventory.read',
          } as unknown as OrcaRlsContext,
          async () => 'ok',
        ),
      ).rejects.toThrow(ApplicationError);

      expect(prismaService.$transaction).not.toHaveBeenCalled();
    });

    it('sets transaction-local parameters for TENANT scope and executes callback', async () => {
      const result = await prismaService.withOrcaContext(
        {
          actorScope: 'TENANT',
          sellerUserId: SELLER_USER_ID,
          tenantId: TENANT_ID,
          warehouseId: WAREHOUSE_ID,
          action: 'inventory.read',
        },
        async () => 'tenant-result',
      );

      expect(result).toBe('tenant-result');
      expect(prismaService.$transaction).toHaveBeenCalledTimes(1);
      expect(mockTx.$queryRaw).toHaveBeenCalledTimes(1);
      const [sql, ...values] = mockTx.$queryRaw.mock.calls[0];
      expect(sql.join('?')).toContain("set_config('app.actor_scope', ?, true)");
      expect(sql.join('?')).toContain(
        "set_config('app.is_platform_admin', 'false', true)",
      );
      expect(values).toEqual([
        'TENANT',
        SELLER_USER_ID,
        '',
        '',
        '',
        TENANT_ID,
        WAREHOUSE_ID,
        'inventory.read',
      ]);
    });

    it('sets transaction-local parameters for PLATFORM scope and executes callback', async () => {
      const result = await prismaService.withOrcaContext(
        {
          actorScope: 'PLATFORM',
          platformUserId: PLATFORM_USER_ID,
          action: 'warehouse.read',
        },
        async () => 'platform-result',
      );

      expect(result).toBe('platform-result');
      expect(prismaService.$transaction).toHaveBeenCalledTimes(1);
      expect(mockTx.$queryRaw).toHaveBeenCalledTimes(1);
      expect(mockTx.$queryRaw.mock.calls[0].slice(1)).toEqual([
        'PLATFORM',
        '',
        PLATFORM_USER_ID,
        '',
        '',
        '',
        '',
        'warehouse.read',
      ]);
    });

    it('sets transaction-local parameters for SYSTEM scope via withSystemJobContext', async () => {
      const result = await prismaService.withSystemJobContext(
        'iam_outbox_audit',
        'outbox.update',
        async () => 'system-result',
        { tenantId: TENANT_ID, jobId: 'job-123' },
      );

      expect(result).toBe('system-result');
      expect(prismaService.$transaction).toHaveBeenCalledTimes(1);
      expect(mockTx.$queryRaw).toHaveBeenCalledTimes(1);
      expect(mockTx.$queryRaw.mock.calls[0].slice(1)).toEqual([
        'SYSTEM',
        '',
        '',
        'iam_outbox_audit',
        'job-123',
        TENANT_ID,
        '',
        'outbox.update',
      ]);
    });
  });
});
