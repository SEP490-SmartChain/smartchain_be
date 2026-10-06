import { randomUUID } from 'node:crypto';

import type { PrismaClient } from '@prisma/client';

/**
 * Real principals for RLS integration specs. ORCA policies resolve the actor from the database
 * (user row, role grant, warehouse assignment), so a random UUID in `app.seller_user` is not a
 * principal and proves nothing about authorization. Every id returned here exists in the DB with
 * exactly the role it was created with.
 *
 * Fixtures are written through the owner connection (the migration owner / superuser of the
 * dedicated `*_test` database). Only the behavior under test runs through the restricted app role.
 */

export type SellerRoleCode = 'SELLER_OWNER' | 'SELLER_STAFF';
export type PlatformRoleCode =
  | 'ORCA_ADMIN'
  | 'OPS_DISPATCHER'
  | 'WAREHOUSE_MANAGER'
  | 'WAREHOUSE_STAFF'
  | 'ORCA_ACCOUNTANT';

export class IntegrationPrincipals {
  private readonly sellerUserIds: string[] = [];
  private readonly platformUserIds: string[] = [];
  private readonly roleIds = new Map<string, string>();

  constructor(private readonly ownerDb: PrismaClient) {}

  /** Seller user of `tenantId` (the tenant row must already exist); `null` creates a roleless user. */
  async sellerUser(
    tenantId: string,
    roleCode: SellerRoleCode | null,
  ): Promise<string> {
    const id = randomUUID();
    await this.ownerDb.user.create({
      data: {
        id,
        tenantId,
        email: `it-${id}@example.test`,
        fullName: roleCode ?? 'NO_ROLE',
        passwordHash: 'synthetic-fixture-hash',
        status: 'ACTIVE',
      },
    });
    this.sellerUserIds.push(id);
    if (roleCode !== null) {
      await this.ownerDb.userRole.create({
        data: { userId: id, tenantId, roleId: await this.roleId(roleCode) },
      });
    }
    return id;
  }

  /** Platform user holding `roleCode`; warehouse assignments are added with `assignWarehouse`. */
  async platformUser(roleCode: PlatformRoleCode): Promise<string> {
    const id = randomUUID();
    await this.ownerDb.platformUser.create({
      data: {
        id,
        email: `it-${id}@example.test`,
        passwordHash: 'synthetic-fixture-hash',
        fullName: roleCode,
        status: 'ACTIVE',
      },
    });
    this.platformUserIds.push(id);
    await this.ownerDb.platformUserRole.create({
      data: { platformUserId: id, roleId: await this.roleId(roleCode) },
    });
    return id;
  }

  async assignWarehouse(
    platformUserId: string,
    warehouseId: string,
  ): Promise<void> {
    await this.ownerDb.platformUserWarehouse.create({
      data: { platformUserId, warehouseId },
    });
  }

  /** Remove everything created here; call before deleting the tenants/warehouses it points at. */
  async cleanup(): Promise<void> {
    await this.ownerDb.platformUserWarehouse.deleteMany({
      where: { platformUserId: { in: this.platformUserIds } },
    });
    await this.ownerDb.platformUserRole.deleteMany({
      where: { platformUserId: { in: this.platformUserIds } },
    });
    await this.ownerDb.platformUser.deleteMany({
      where: { id: { in: this.platformUserIds } },
    });
    await this.ownerDb.userRole.deleteMany({
      where: { userId: { in: this.sellerUserIds } },
    });
    await this.ownerDb.user.deleteMany({
      where: { id: { in: this.sellerUserIds } },
    });
  }

  private async roleId(code: string): Promise<string> {
    const cached = this.roleIds.get(code);
    if (cached !== undefined) return cached;
    const role = await this.ownerDb.role.upsert({
      where: { code },
      create: { code, name: code },
      update: {},
    });
    this.roleIds.set(code, role.id);
    return role.id;
  }
}
