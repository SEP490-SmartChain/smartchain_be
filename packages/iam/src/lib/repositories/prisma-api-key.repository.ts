import { Injectable } from '@nestjs/common';

import { PrismaService } from '@smartchain/db';

import type { StoredApiKey } from '../domain/api-key.types';
import { ApiKeyRepository } from './api-key.repository';

@Injectable()
export class PrismaApiKeyRepository extends ApiKeyRepository {
  constructor(private readonly db: PrismaService) {
    super();
  }

  override async findActiveByPrefix(
    keyPrefix: string,
    now: Date,
  ): Promise<StoredApiKey | null> {
    return this.db.$transaction(async (tx) => {
      // Exact prefix discovery is the only pre-authentication read RLS allows on
      // tenant_api_keys (policy api_key_prefix_lookup). The filters below repeat
      // the policy so the query stays correct where RLS is not enforced.
      await tx.$executeRaw`SELECT set_config('app.api_key_prefix', ${keyPrefix}, true)`;
      const key = await tx.tenantApiKey.findFirst({
        where: {
          keyPrefix,
          status: 'ACTIVE',
          revokedAt: null,
          deletedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        select: {
          id: true,
          tenantId: true,
          keyHash: true,
          scopes: true,
          tenant: { select: { status: true, deletedAt: true } },
        },
      });
      if (key === null) return null;
      return {
        id: key.id,
        tenantId: key.tenantId,
        keyHash: key.keyHash,
        scopes: key.scopes,
        isTenantActive:
          key.tenant.status === 'ACTIVE' && key.tenant.deletedAt === null,
      };
    });
  }
}
