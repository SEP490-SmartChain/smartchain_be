import {
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  async withTenant<TResult>(
    tenantId: string,
    operation: (transaction: Prisma.TransactionClient) => Promise<TResult>,
  ): Promise<TResult> {
    return this.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT set_config('app.current_tenant', ${tenantId}, true)`;

      return operation(transaction);
    });
  }

  async withPlatformAdmin<TResult>(
    operation: (transaction: Prisma.TransactionClient) => Promise<TResult>,
  ): Promise<TResult> {
    return this.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT set_config('app.is_platform_admin', 'true', true)`;

      return operation(transaction);
    });
  }

  async withPlatformUser<TResult>(
    platformUserId: string,
    operation: (transaction: Prisma.TransactionClient) => Promise<TResult>,
  ): Promise<TResult> {
    return this.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT set_config('app.platform_user', ${platformUserId}, true)`;

      return operation(transaction);
    });
  }
}
