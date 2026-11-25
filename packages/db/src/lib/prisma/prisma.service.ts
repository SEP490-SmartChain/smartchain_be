import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
  Optional,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

import { ApplicationError } from '@orca/shared';

import {
  type OrcaDatabaseContext,
  validateOrcaDatabaseContext,
} from './orca-database-context';
import {
  type OrcaRlsAction,
  type OrcaRlsContext,
  validateOrcaRlsContext,
} from './orca-rls-context';

/**
 * Resolves the datasource override from explicit configuration only.
 * - `ORCA_PROCESS_TYPE=worker` (set in apps/worker/src/main.ts) REQUIRES
 *   `WORKER_DATABASE_URL`; no silent fallback to the API role `app_user`.
 * - Any other process keeps the default `DATABASE_URL` from the Prisma schema.
 */
function resolveWorkerDatasourceUrl(): string | undefined {
  if (process.env['ORCA_PROCESS_TYPE'] !== 'worker') {
    return undefined;
  }
  const workerUrl = process.env['WORKER_DATABASE_URL']?.trim();
  if (!workerUrl) {
    throw new Error(
      'WORKER_DATABASE_URL is required when ORCA_PROCESS_TYPE=worker (role orca_worker_app).',
    );
  }
  return workerUrl;
}

function transactionFailure(error: unknown): never {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    ['P2028', 'P2024', 'P1001', 'P1002', 'P1017'].includes(error.code)
  ) {
    throw new ApplicationError({
      category: 'DEPENDENCY_UNAVAILABLE',
      code: 'DATABASE.TRANSACTION_UNAVAILABLE',
      message:
        'Database operation is temporarily unavailable. Check the result before retrying the same operation.',
      messageKey: 'common.dependencyUnavailable',
      retryable: true,
      cause: error,
    });
  }
  throw error;
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  // Nest has no provider for this interface-typed param; tests pass options directly.
  constructor(@Optional() options?: Prisma.PrismaClientOptions) {
    const workerUrl = resolveWorkerDatasourceUrl();

    super({
      ...options,
      // Pick/putback include authorization, locks, ledger and outbox in one atomic unit.
      // Keep a finite budget above the observed 5–8s local work; never replay callbacks here.
      transactionOptions: {
        maxWait: 2000,
        timeout: 10000,
        ...options?.transactionOptions,
      },
      ...(workerUrl ? { datasources: { db: { url: workerUrl } } } : {}),
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * Applies parameterized transaction-local ORCA RLS settings to an active transaction.
   */
  static async applyOrcaContext(
    transaction: Prisma.TransactionClient,
    ctx: OrcaRlsContext,
  ): Promise<void> {
    validateOrcaRlsContext(ctx);

    const actorScope = ctx.actorScope;
    const sellerUser =
      ctx.actorScope === 'TENANT' ? (ctx.sellerUserId ?? '') : '';
    const platformUser =
      ctx.actorScope === 'PLATFORM' ? (ctx.platformUserId ?? '') : '';
    const systemJob = ctx.actorScope === 'SYSTEM' ? (ctx.systemJob ?? '') : '';
    const jobId = ctx.actorScope === 'SYSTEM' ? (ctx.jobId ?? '') : '';
    const currentTenant = ctx.tenantId ?? '';
    const warehouse =
      ctx.actorScope !== 'SYSTEM' ? (ctx.warehouseId ?? '') : '';
    const action = ctx.action;

    await transaction.$queryRaw`SELECT
      set_config('app.actor_scope', ${actorScope}, true),
      set_config('app.seller_user', ${sellerUser}, true),
      set_config('app.platform_user', ${platformUser}, true),
      set_config('app.system_job', ${systemJob}, true),
      set_config('app.job_id', ${jobId}, true),
      set_config('app.current_tenant', ${currentTenant}, true),
      set_config('app.warehouse', ${warehouse}, true),
      set_config('app.orca_action', ${action}, true),
      set_config('app.is_platform_admin', 'false', true),
      set_config('app.is_worker', 'false', true)`;
  }

  /**
   * Executes an operation inside a database transaction with verified ORCA RLS context.
   */
  async withOrcaContext<TResult>(
    ctx: OrcaRlsContext,
    operation: (transaction: Prisma.TransactionClient) => Promise<TResult>,
    txOptions?: { isolationLevel?: Prisma.TransactionIsolationLevel },
  ): Promise<TResult> {
    validateOrcaRlsContext(ctx);

    return this.$transaction(
      async (transaction) => {
        await PrismaService.applyOrcaContext(transaction, ctx);
        return operation(transaction);
      },
      txOptions?.isolationLevel
        ? { isolationLevel: txOptions.isolationLevel }
        : undefined,
    ).catch(transactionFailure);
  }

  /** Strict human-actor entry point; shares transaction settings with the worker-aware helper. */
  async withOrcaActor<TResult>(
    context: OrcaDatabaseContext,
    operation: (transaction: Prisma.TransactionClient) => Promise<TResult>,
  ): Promise<TResult> {
    validateOrcaDatabaseContext(context);
    return this.withOrcaContext(context, operation);
  }

  /**
   * Executes a background job operation under SYSTEM scope.
   */
  async withSystemJobContext<TResult>(
    systemJob: string,
    action: OrcaRlsAction,
    operation: (transaction: Prisma.TransactionClient) => Promise<TResult>,
    options?: {
      jobId?: string;
      tenantId?: string;
      isolationLevel?: Prisma.TransactionIsolationLevel;
    },
  ): Promise<TResult> {
    return this.withOrcaContext(
      {
        actorScope: 'SYSTEM',
        systemJob,
        action,
        jobId: options?.jobId,
        tenantId: options?.tenantId,
      },
      operation,
      options?.isolationLevel
        ? { isolationLevel: options.isolationLevel }
        : undefined,
    );
  }

  /**
   * @deprecated Use `withOrcaContext` instead. Does not satisfy ORCA RLS policies for locked tables.
   */
  async withTenant<TResult>(
    tenantId: string,
    operation: (transaction: Prisma.TransactionClient) => Promise<TResult>,
  ): Promise<TResult> {
    return this.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT set_config('app.current_tenant', ${tenantId}, true)`;

      return operation(transaction);
    }).catch(transactionFailure);
  }

  /**
   * @deprecated Use `withOrcaContext` with PLATFORM scope instead. `app.is_platform_admin` is ignored by ORCA RLS policies.
   */
  async withPlatformAdmin<TResult>(
    operation: (transaction: Prisma.TransactionClient) => Promise<TResult>,
  ): Promise<TResult> {
    return this.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT set_config('app.is_platform_admin', 'true', true)`;

      return operation(transaction);
    }).catch(transactionFailure);
  }

  /**
   * @deprecated Use `withOrcaContext` with PLATFORM scope instead.
   */
  async withPlatformUser<TResult>(
    platformUserId: string,
    operation: (transaction: Prisma.TransactionClient) => Promise<TResult>,
  ): Promise<TResult> {
    return this.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT set_config('app.platform_user', ${platformUserId}, true)`;

      return operation(transaction);
    }).catch(transactionFailure);
  }
}
