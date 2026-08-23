import { Injectable } from '@nestjs/common';

/**
 * Bọc Prisma client. Sau khi chạy `prisma generate`, đổi thành:
 *
 *   export class PrismaService extends PrismaClient
 *     implements OnModuleInit, OnModuleDestroy { ... }
 *
 * `withTenant()` là chỗ set RLS context cho mỗi request:
 *   SET LOCAL app.current_tenant = '<tenantId>'
 */
@Injectable()
export class PrismaService {
  // TODO: nối Prisma client sau khi có schema.
}
