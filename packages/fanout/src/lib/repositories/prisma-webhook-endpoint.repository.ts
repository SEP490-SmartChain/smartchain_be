import { Injectable } from '@nestjs/common';
import type { WebhookEndpoint, WebhookEndpointStatus } from '@prisma/client';

import { PrismaService } from '@smartchain/db';

import { WebhookEndpointRepository } from './webhook-endpoint.repository';

/**
 * Prisma implementation of WebhookEndpointRepository
 * Enforces Row-Level Security (RLS) via db.withTenant()
 */
@Injectable()
export class PrismaWebhookEndpointRepository extends WebhookEndpointRepository {
  constructor(private readonly db: PrismaService) {
    super();
  }

  override async create(
    tenantId: string,
    data: {
      url: string;
      secret: string;
      eventTypes: string[];
      isActive: boolean;
    },
  ): Promise<WebhookEndpoint> {
    return this.db.withTenant(tenantId, async (tx) => {
      return tx.webhookEndpoint.create({
        data: {
          tenantId,
          url: data.url,
          secret: data.secret,
          eventTypes: data.eventTypes,
          isActive: data.isActive,
        },
      });
    });
  }

  override async findAll(
    tenantId: string,
    includeInactive = false,
  ): Promise<WebhookEndpoint[]> {
    return this.db.withTenant(tenantId, async (tx) => {
      return tx.webhookEndpoint.findMany({
        where: {
          tenantId,
          deletedAt: null,
          ...(includeInactive ? {} : { isActive: true }),
        },
        orderBy: { createdAt: 'desc' },
      });
    });
  }

  override async findById(
    tenantId: string,
    id: string,
  ): Promise<WebhookEndpoint | null> {
    return this.db.withTenant(tenantId, async (tx) => {
      return tx.webhookEndpoint.findFirst({
        where: {
          id,
          tenantId,
          deletedAt: null,
        },
      });
    });
  }

  override async update(
    tenantId: string,
    id: string,
    data: {
      url?: string;
      secret?: string;
      eventTypes?: string[];
      isActive?: boolean;
      status?: WebhookEndpointStatus;
      lastPingAt?: Date | null;
      lastPingMessage?: string | null;
    },
  ): Promise<WebhookEndpoint | null> {
    return this.db.withTenant(tenantId, async (tx) => {
      try {
        return await tx.webhookEndpoint.update({
          where: {
            id,
            tenantId,
            deletedAt: null,
          },
          data: {
            ...(data.url !== undefined && { url: data.url }),
            ...(data.secret !== undefined && { secret: data.secret }),
            ...(data.eventTypes !== undefined && {
              eventTypes: data.eventTypes,
            }),
            ...(data.isActive !== undefined && { isActive: data.isActive }),
            ...(data.status !== undefined && { status: data.status }),
            ...(data.lastPingAt !== undefined && {
              lastPingAt: data.lastPingAt,
            }),
            ...(data.lastPingMessage !== undefined && {
              lastPingMessage: data.lastPingMessage,
            }),
          },
        });
      } catch (e) {
        if ((e as { code?: string }).code === 'P2025') {
          return null;
        }
        throw e;
      }
    });
  }

  override async delete(tenantId: string, id: string): Promise<boolean> {
    return this.db.withTenant(tenantId, async (tx) => {
      try {
        await tx.webhookEndpoint.update({
          where: {
            id,
            tenantId,
            deletedAt: null,
          },
          data: { deletedAt: new Date() },
        });
        return true;
      } catch (e) {
        if ((e as { code?: string }).code === 'P2025') {
          return false;
        }
        throw e;
      }
    });
  }

  override async countActive(tenantId: string): Promise<number> {
    return this.db.withTenant(tenantId, async (tx) => {
      return tx.webhookEndpoint.count({
        where: {
          tenantId,
          isActive: true,
          deletedAt: null,
        },
      });
    });
  }
}
