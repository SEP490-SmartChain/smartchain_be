import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '@orca/db';
import { ApplicationError, type CursorPaginatedData } from '@orca/shared';

import type { AuthPrincipal } from '../domain/auth.types';
import { isPlatformRole, WAREHOUSE_ASSIGNABLE_ROLES } from '../domain/authz';
import { orcaDatabaseContext } from '../domain/orca-database-access';
import { buildOrcaContext } from '../domain/orca-context';
import type {
  PlatformStaffQueryDto,
  PlatformStaffResponseDto,
  StaffWarehouseOptionDto,
} from '../dto/platform-staff.dto';

const STAFF_SELECT = {
  id: true,
  email: true,
  fullName: true,
  warehouseAssignments: {
    where: { revokedAt: null },
    select: { warehouseId: true },
  },
} satisfies Prisma.PlatformUserSelect;
type StaffRecord = Prisma.PlatformUserGetPayload<{
  select: typeof STAFF_SELECT;
}>;
function toStaff(record: StaffRecord): PlatformStaffResponseDto {
  return {
    userId: record.id,
    email: record.email,
    fullName: record.fullName,
    warehouseIds: record.warehouseAssignments
      .map((item) => item.warehouseId)
      .sort(),
  };
}
function page<T>(
  items: T[],
  limit: number,
  id: (item: T) => string,
): CursorPaginatedData<T> {
  const hasNext = items.length > limit;
  const visible = items.slice(0, limit);
  const last = visible.at(-1);
  return {
    items: visible,
    pagination: {
      limit,
      hasNext,
      nextCursor: hasNext && last !== undefined ? id(last) : null,
    },
  };
}

@Injectable()
export class PlatformStaffRepository {
  constructor(private readonly db: PrismaService) {}

  async hasActiveAdminEmail(
    actor: AuthPrincipal,
    email: string,
  ): Promise<boolean> {
    return this.db.withOrcaContext(
      buildOrcaContext(actor, 'staff.read'),
      async (tx) => {
        const users = await tx.platformUser.findMany({
          where: {
            email: { equals: email, mode: 'insensitive' },
            deletedAt: null,
          },
          select: {
            status: true,
            roleGrants: {
              where: { revokedAt: null, role: { deletedAt: null } },
              select: { role: { select: { code: true } } },
            },
          },
          take: 2,
        });
        const user = users[0];
        const roles = user?.roleGrants.map(({ role }) => role.code) ?? [];
        return (
          users.length === 1 &&
          user?.status === 'ACTIVE' &&
          roles.includes('ORCA_ADMIN') &&
          roles.every(isPlatformRole)
        );
      },
    );
  }

  async putawayOptions(actor: AuthPrincipal, warehouseId: string) {
    return this.db.withOrcaContext(
      orcaDatabaseContext(actor, 'putaway.read', { warehouseId }),
      async (tx) => {
        const [role] = await tx.$queryRaw<
          { allowed: boolean }[]
        >`SELECT public.orca_putaway_allowed(${warehouseId}::uuid) AND public.orca_has_platform_role(ARRAY['WAREHOUSE_MANAGER']) AS allowed`;
        if (!role?.allowed)
          throw new ApplicationError({
            category: 'AUTHORIZATION',
            code: 'IAM.FORBIDDEN',
            message: 'Live assigned Manager is required.',
            messageKey: 'common.forbidden',
          });
        return tx.$queryRaw<
          { id: string; fullName: string }[]
        >`SELECT id,full_name AS "fullName" FROM platform_users WHERE public.orca_putaway_staff(id,${warehouseId}::uuid) ORDER BY full_name,id LIMIT 500`;
      },
    );
  }

  async list(
    actor: AuthPrincipal,
    query: PlatformStaffQueryDto,
  ): Promise<CursorPaginatedData<PlatformStaffResponseDto>> {
    return this.db.withOrcaContext(
      buildOrcaContext(actor, 'staff.read'),
      async (tx) => {
        const items = await tx.platformUser.findMany({
          where: {
            deletedAt: null,
            status: 'ACTIVE',
            roleGrants: {
              some: {
                revokedAt: null,
                role: {
                  code: {
                    in: [...WAREHOUSE_ASSIGNABLE_ROLES],
                  },
                },
              },
            },
            ...(query.cursor ? { id: { gt: query.cursor } } : {}),
            ...(query.search
              ? {
                  OR: [
                    {
                      fullName: { contains: query.search, mode: 'insensitive' },
                    },
                    { email: { contains: query.search, mode: 'insensitive' } },
                  ],
                }
              : {}),
          },
          select: STAFF_SELECT,
          orderBy: { id: 'asc' },
          take: query.limit + 1,
        });
        return page(items.map(toStaff), query.limit, (item) => item.userId);
      },
    );
  }

  async warehouseOptions(
    actor: AuthPrincipal,
    query: PlatformStaffQueryDto,
  ): Promise<CursorPaginatedData<StaffWarehouseOptionDto>> {
    return this.db.withOrcaContext(
      buildOrcaContext(actor, 'warehouse.read'),
      async (tx) => {
        const items = await tx.warehouse.findMany({
          where: {
            ownershipScope: 'PLATFORM',
            tenantId: null,
            deletedAt: null,
            status: 'ACTIVE',
            ...(query.cursor ? { id: { gt: query.cursor } } : {}),
            ...(query.search
              ? {
                  OR: [
                    { name: { contains: query.search, mode: 'insensitive' } },
                    { code: { contains: query.search, mode: 'insensitive' } },
                  ],
                }
              : {}),
          },
          select: { id: true, code: true, name: true },
          orderBy: { id: 'asc' },
          take: query.limit + 1,
        });
        return page(items, query.limit, (item) => item.id);
      },
    );
  }

  async replace(
    actor: AuthPrincipal,
    targetId: string,
    warehouseIds: readonly string[],
    now: Date,
  ): Promise<PlatformStaffResponseDto> {
    return this.db.withOrcaContext(
      buildOrcaContext(actor, 'staff.update'),
      async (tx) => {
        // Serialize replacement requests for the same user, including an empty assignment set.
        await tx.$queryRaw`SELECT id FROM platform_users WHERE id = ${targetId}::uuid FOR UPDATE`;
        const target = await tx.platformUser.findFirst({
          where: {
            id: targetId,
            deletedAt: null,
            status: 'ACTIVE',
            roleGrants: {
              some: {
                revokedAt: null,
                role: {
                  code: {
                    in: [...WAREHOUSE_ASSIGNABLE_ROLES],
                  },
                },
              },
            },
          },
          select: STAFF_SELECT,
        });
        if (!target)
          throw new ApplicationError({
            category: 'NOT_FOUND',
            code: 'IAM.PLATFORM_STAFF_NOT_FOUND',
            message: 'Active platform staff account was not found.',
            messageKey: 'platformStaff.notFound',
          });
        const current = toStaff(target);
        const requested = warehouseIds.map((id) => id.toLowerCase()).sort();
        if (
          current.warehouseIds.length === requested.length &&
          current.warehouseIds.every((id, index) => id === requested[index])
        )
          return current;

        // Validate under the warehouse resource policy, then restore the staff action.
        await PrismaService.applyOrcaContext(
          tx,
          buildOrcaContext(actor, 'warehouse.read'),
        );
        const valid = await tx.warehouse.findMany({
          where: {
            id: { in: requested },
            ownershipScope: 'PLATFORM',
            tenantId: null,
            deletedAt: null,
            status: 'ACTIVE',
          },
          select: { id: true },
        });
        if (valid.length !== requested.length)
          throw new ApplicationError({
            category: 'VALIDATION',
            code: 'IAM.INVALID_WAREHOUSE_ASSIGNMENT',
            message: 'Choose only active platform warehouses.',
            messageKey: 'platformStaff.invalidWarehouse',
          });
        await PrismaService.applyOrcaContext(
          tx,
          buildOrcaContext(actor, 'staff.update'),
        );
        await tx.platformUserWarehouse.updateMany({
          where: {
            platformUserId: targetId,
            revokedAt: null,
            warehouseId: { notIn: requested },
          },
          data: { revokedAt: now },
        });
        const additions = requested.filter(
          (id) => !current.warehouseIds.includes(id),
        );
        if (additions.length)
          await tx.platformUserWarehouse.createMany({
            data: additions.map((warehouseId) => ({
              platformUserId: targetId,
              warehouseId,
              assignedBy: actor.userId,
              assignedAt: now,
            })),
          });
        await tx.outboxEvent.createMany({
          data: [
            {
              ownerScope: 'PLATFORM',
              tenantId: null,
              aggregateType: 'platform_user',
              aggregateId: targetId,
              type: 'platform_user.warehouses_assigned',
              payload: {
                version: 1,
                actorUserId: actor.userId,
                targetUserId: targetId,
                before: { warehouseIds: current.warehouseIds },
                after: { warehouseIds: requested },
                updatedAt: now.toISOString(),
              },
            },
          ],
        });
        return { ...current, warehouseIds: requested };
      },
    );
  }
}
