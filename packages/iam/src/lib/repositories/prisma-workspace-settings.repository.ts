import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { PrismaService } from '@smartchain/db';

import {
  WORKSPACE_UPDATED_EVENT_VERSION,
  type UpdateWorkspaceSettingsCommand,
  type WorkspaceSettings,
  type WorkspaceUpdatedEventV1,
} from '../domain/workspace-settings.types';
import { WorkspaceSettingsRepository } from './workspace-settings.repository';

const WORKSPACE_LOGO_KEY = 'WORKSPACE_LOGO_KEY';

@Injectable()
export class PrismaWorkspaceSettingsRepository extends WorkspaceSettingsRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  override get(tenantId: string): Promise<WorkspaceSettings | null> {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const [tenant, logo] = await Promise.all([
        tx.tenant.findFirst({
          where: { id: tenantId, deletedAt: null },
          select: { id: true, name: true, updatedAt: true },
        }),
        tx.tenantSetting.findFirst({
          where: { tenantId, key: WORKSPACE_LOGO_KEY, deletedAt: null },
          select: { value: true },
        }),
      ]);

      return tenant
        ? {
            tenantId: tenant.id,
            name: tenant.name,
            logoKey: logo?.value ?? null,
            updatedAt: tenant.updatedAt,
          }
        : null;
    });
  }

  override update(
    command: UpdateWorkspaceSettingsCommand,
  ): Promise<WorkspaceSettings | null> {
    return this.prisma.withOrcaContext(
      {
        actorScope: 'TENANT',
        sellerUserId: command.actorUserId,
        tenantId: command.tenantId,
        action: 'workspace.update',
      },
      async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM tenants
        WHERE id = ${command.tenantId}::uuid AND deleted_at IS NULL
        FOR UPDATE
      `;
        if (locked.length === 0) return null;

        const [tenant, logo] = await Promise.all([
          tx.tenant.findFirst({
            where: { id: command.tenantId, deletedAt: null },
            select: { id: true, name: true, updatedAt: true },
          }),
          tx.tenantSetting.findFirst({
            where: {
              tenantId: command.tenantId,
              key: WORKSPACE_LOGO_KEY,
              deletedAt: null,
            },
            select: { value: true },
          }),
        ]);
        if (!tenant) return null;

        const before = { name: tenant.name, logoKey: logo?.value ?? null };
        const after = {
          name: command.name ?? before.name,
          logoKey:
            command.logoKey === undefined ? before.logoKey : command.logoKey,
        };
        const changed =
          before.name !== after.name || before.logoKey !== after.logoKey;

        if (changed) {
          await tx.tenant.update({
            where: { id: command.tenantId },
            data: {
              ...(before.name !== after.name ? { name: after.name } : {}),
              updatedAt: command.updatedAt,
            },
          });
        }

        if (command.logoKey !== undefined) {
          if (command.logoKey === null) {
            await tx.tenantSetting.updateMany({
              where: {
                tenantId: command.tenantId,
                key: WORKSPACE_LOGO_KEY,
                deletedAt: null,
              },
              data: { deletedAt: command.updatedAt },
            });
          } else {
            await tx.tenantSetting.upsert({
              where: {
                tenantId_key: {
                  tenantId: command.tenantId,
                  key: WORKSPACE_LOGO_KEY,
                },
              },
              create: {
                tenantId: command.tenantId,
                key: WORKSPACE_LOGO_KEY,
                value: command.logoKey,
              },
              update: {
                value: command.logoKey,
                deletedAt: null,
                updatedAt: command.updatedAt,
              },
            });
          }
        }

        if (changed) {
          const payload: WorkspaceUpdatedEventV1 = {
            version: WORKSPACE_UPDATED_EVENT_VERSION,
            tenantId: command.tenantId,
            actorUserId: command.actorUserId,
            before,
            after,
            timestamp: command.updatedAt.toISOString(),
          };
          // createMany = INSERT without RETURNING: tenant producers may write outbox but RLS denies reading it back.
          await tx.outboxEvent.createMany({
            data: [
              {
                tenantId: command.tenantId,
                aggregateType: 'tenant',
                aggregateId: command.tenantId,
                type: 'tenant.workspace_updated',
                payload: payload as unknown as Prisma.InputJsonValue,
                status: 'PENDING',
              },
            ],
          });
        }

        return {
          tenantId: command.tenantId,
          name: after.name,
          logoKey: after.logoKey,
          updatedAt: changed ? command.updatedAt : tenant.updatedAt,
        };
      },
    );
  }
}
