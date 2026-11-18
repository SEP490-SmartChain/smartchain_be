import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';

import {
  API_KEY_EVENT_VERSION,
  API_KEY_ISSUED_EVENT,
  API_KEY_REVOKED_EVENT,
  type ApiKeyIssuedEventV1,
  type ApiKeyRevokedEventV1,
} from '../domain/api-key-events';
import {
  API_KEY_LAST_USED_RESOLUTION_MS,
  isApiKeyScope,
  resolveApiKeyStatus,
  type ApiKeyListFilter,
  type ApiKeyPage,
  type ApiKeySummary,
  type CreateApiKeyCommand,
  type RevokeApiKeyCommand,
  type RevokeApiKeyResult,
  type StoredApiKey,
} from '../domain/api-key.types';
import { ApiKeyRepository } from './api-key.repository';

/** Không bao giờ chọn `keyHash` cho dữ liệu trả ra ngoài repository. */
const SUMMARY_SELECT = {
  id: true,
  name: true,
  keyPrefix: true,
  scopes: true,
  status: true,
  createdAt: true,
  expiresAt: true,
  lastUsedAt: true,
  revokedAt: true,
} as const satisfies Prisma.TenantApiKeySelect;

type SummaryRecord = Prisma.TenantApiKeyGetPayload<{
  select: typeof SUMMARY_SELECT;
}>;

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
          notificationOwnerUserId: true,
          tenant: { select: { status: true, deletedAt: true } },
        },
      });
      if (key === null) return null;
      return {
        id: key.id,
        tenantId: key.tenantId,
        keyHash: key.keyHash,
        scopes: key.scopes,
        ...(key.notificationOwnerUserId
          ? { notificationOwnerUserId: key.notificationOwnerUserId }
          : {}),
        isTenantActive:
          key.tenant.status === 'ACTIVE' && key.tenant.deletedAt === null,
        isTenantPresent: key.tenant.deletedAt === null,
      };
    });
  }

  override async create(command: CreateApiKeyCommand): Promise<ApiKeySummary> {
    return this.db.withOrcaContext(
      {
        actorScope: 'TENANT',
        sellerUserId: command.actorUserId,
        tenantId: command.tenantId,
        action: 'api_key.create',
      },
      async (tx) => {
        const record = await tx.tenantApiKey.create({
          data: {
            tenantId: command.tenantId,
            name: command.name,
            keyPrefix: command.keyPrefix,
            keyHash: command.keyHash,
            scopes: [...command.scopes],
            notificationOwnerUserId: command.notificationOwnerUserId,
            expiresAt: command.expiresAt,
          },
          select: SUMMARY_SELECT,
        });
        const payload: ApiKeyIssuedEventV1 = {
          version: API_KEY_EVENT_VERSION,
          actorUserId: command.actorUserId,
          apiKeyId: record.id,
          name: record.name,
          keyPrefix: record.keyPrefix,
          scopes: record.scopes,
          expiresAt: record.expiresAt?.toISOString() ?? null,
          issuedAt: command.now.toISOString(),
        };
        // createMany = INSERT without RETURNING: tenant producers may write outbox but RLS denies reading it back.
        await tx.outboxEvent.createMany({
          data: [
            {
              tenantId: command.tenantId,
              aggregateType: 'tenant',
              aggregateId: command.tenantId,
              type: API_KEY_ISSUED_EVENT,
              payload: { ...payload },
            },
          ],
        });
        return this.toSummary(record, command.now);
      },
    );
  }

  override async list(
    tenantId: string,
    filter: ApiKeyListFilter,
    now: Date,
  ): Promise<ApiKeyPage> {
    return this.db.withTenant(tenantId, async (tx) => {
      const records = await tx.tenantApiKey.findMany({
        where: { tenantId, deletedAt: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...(filter.cursor === undefined
          ? {}
          : { cursor: { id: filter.cursor }, skip: 1 }),
        take: filter.limit + 1,
        select: SUMMARY_SELECT,
      });
      const hasNext = records.length > filter.limit;
      const page = records.slice(0, filter.limit);

      return {
        items: page.map((record) => this.toSummary(record, now)),
        pagination: {
          limit: filter.limit,
          hasNext,
          nextCursor: hasNext ? (page.at(-1)?.id ?? null) : null,
        },
      };
    });
  }

  override async revoke(
    command: RevokeApiKeyCommand,
  ): Promise<RevokeApiKeyResult> {
    return this.db.withOrcaContext(
      {
        actorScope: 'TENANT',
        sellerUserId: command.actorUserId,
        tenantId: command.tenantId,
        action: 'api_key.update',
      },
      async (tx) => {
        const { count } = await tx.tenantApiKey.updateMany({
          where: {
            id: command.id,
            tenantId: command.tenantId,
            deletedAt: null,
            status: 'ACTIVE',
          },
          data: { status: 'REVOKED', revokedAt: command.now },
        });
        const record = await tx.tenantApiKey.findFirst({
          where: {
            id: command.id,
            tenantId: command.tenantId,
            deletedAt: null,
          },
          select: SUMMARY_SELECT,
        });
        if (record === null) return { status: 'NOT_FOUND' };
        if (count === 0) return { status: 'ALREADY_REVOKED' };

        const payload: ApiKeyRevokedEventV1 = {
          version: API_KEY_EVENT_VERSION,
          actorUserId: command.actorUserId,
          apiKeyId: record.id,
          name: record.name,
          keyPrefix: record.keyPrefix,
          revokedAt: command.now.toISOString(),
        };
        // createMany = INSERT without RETURNING: tenant producers may write outbox but RLS denies reading it back.
        await tx.outboxEvent.createMany({
          data: [
            {
              tenantId: command.tenantId,
              aggregateType: 'tenant',
              aggregateId: command.tenantId,
              type: API_KEY_REVOKED_EVENT,
              payload: { ...payload },
            },
          ],
        });
        return {
          status: 'REVOKED',
          apiKey: this.toSummary(record, command.now),
        };
      },
    );
  }

  override async markUsed(
    id: string,
    tenantId: string,
    now: Date,
  ): Promise<void> {
    await this.db.withTenant(tenantId, (tx) =>
      tx.tenantApiKey.updateMany({
        where: {
          id,
          tenantId,
          deletedAt: null,
          OR: [
            { lastUsedAt: null },
            {
              lastUsedAt: {
                lt: new Date(now.getTime() - API_KEY_LAST_USED_RESOLUTION_MS),
              },
            },
          ],
        },
        data: { lastUsedAt: now },
      }),
    );
  }

  private toSummary(record: SummaryRecord, now: Date): ApiKeySummary {
    return {
      id: record.id,
      name: record.name,
      keyPrefix: record.keyPrefix,
      scopes: record.scopes.filter(isApiKeyScope),
      status: resolveApiKeyStatus(record, now),
      createdAt: record.createdAt,
      expiresAt: record.expiresAt,
      lastUsedAt: record.lastUsedAt,
      revokedAt: record.revokedAt,
    };
  }
}
