import { Injectable } from '@nestjs/common';

import { PrismaService } from '@orca/db';

import {
  GOOGLE_CLOCK_TOKEN,
  TENANT_SUSPENSION_CHECK_PORT,
  type GoogleOAuthClockPort,
  type TenantSuspensionCheckPort,
} from '../shared';

/** Wall-clock implementation of the Google OAuth clock port. */
export class SystemGoogleOAuthClock implements GoogleOAuthClockPort {
  now(): Date {
    return new Date();
  }

  nowIso(): string {
    return new Date().toISOString();
  }
}

export const GOOGLE_CLOCK_PROVIDER = {
  provide: GOOGLE_CLOCK_TOKEN,
  useFactory: (): GoogleOAuthClockPort => new SystemGoogleOAuthClock(),
};

/**
 * C11 — tenant suspension check backed by the `tenants` table.
 *
 * Uses the platform-scoped Prisma client (no RLS context) because it runs
 * before a tenant session exists. A missing, soft-deleted or SUSPENDED tenant
 * is treated as blacklisted (fail-closed).
 */
@Injectable()
export class GoogleTenantSuspensionCheck implements TenantSuspensionCheckPort {
  constructor(private readonly db: PrismaService) {}

  async isTenantBlacklisted(tenantId: string): Promise<boolean> {
    const tenant = await this.db.tenant.findUnique({
      where: { id: tenantId },
      select: { status: true, deletedAt: true },
    });
    return (
      tenant === null ||
      tenant.deletedAt !== null ||
      tenant.status === 'SUSPENDED'
    );
  }
}

export const TENANT_SUSPENSION_PROVIDER = {
  provide: TENANT_SUSPENSION_CHECK_PORT,
  useClass: GoogleTenantSuspensionCheck,
};
