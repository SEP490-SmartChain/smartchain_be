import { Injectable, Optional } from '@nestjs/common';
import type {
  OutboxEvent,
  PlatformUser,
  Prisma,
  RefreshToken,
  Role,
  Tenant,
  TenantSetting,
  User,
  UserRole,
  UserToken,
} from '@prisma/client';

import { PrismaService } from '@orca/db';

import {
  COLLECTIONS,
  GoogleOAuthDomainError,
  type CollectionMap,
  type CollectionName,
  type CollectionPort,
  type ContentPersistence,
  type OutboxEventDoc,
  type PlatformUserDoc,
  type RefreshTokenDoc,
  type RoleDoc,
  type TenantDoc,
  type TenantSettingDoc,
  type UserDoc,
  type UserRoleDoc,
  type UserTokenDoc,
} from '../shared';
import type { AuthRole } from '../../domain/auth.types';

type PrismaClientLike = PrismaService | Prisma.TransactionClient;
type RoleWithPermissions = Role & {
  permissions: Array<{ permission: { code: string } }>;
};

/** Pre-authentication RLS identity bound to a persistence instance. */
export interface GoogleLoginRlsIdentity {
  readonly email?: string;
  readonly googleSub?: string;
  readonly tenantId?: string;
  readonly sellerUserId?: string;
  readonly taxId?: string;
}

const MAX_COLLECTION_SCAN = 5000;

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function date(value: string | null): Date | null {
  return value === null ? null : new Date(value);
}

function toUserDoc(row: User): UserDoc {
  return {
    id: row.id,
    tenantId: row.tenantId,
    email: row.email,
    passwordHash: row.passwordHash,
    googleSub: row.googleSub ?? null,
    fullName: row.fullName,
    phone: row.phone,
    avatarUrl: row.avatarUrl,
    status: row.status,
    emailVerifiedAt: iso(row.emailVerifiedAt),
    lastLoginAt: iso(row.lastLoginAt),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: iso(row.deletedAt),
  };
}

function toPlatformUserDoc(row: PlatformUser): PlatformUserDoc {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.passwordHash,
    fullName: row.fullName,
    phone: row.phone,
    avatarUrl: row.avatarUrl,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: iso(row.deletedAt),
  };
}

function toTenantDoc(row: Tenant): TenantDoc {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status,
    serviceStatus: row.serviceStatus,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: iso(row.deletedAt),
  };
}

function toTenantSettingDoc(row: TenantSetting): TenantSettingDoc {
  return {
    id: row.id,
    tenantId: row.tenantId,
    key: row.key,
    value: row.value,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: iso(row.deletedAt),
  };
}

function toRoleDoc(row: RoleWithPermissions): RoleDoc {
  return {
    id: row.id,
    code: row.code as AuthRole,
    name: row.name,
    description: row.description,
    permissions: row.permissions.map((entry) => entry.permission.code),
    deletedAt: iso(row.deletedAt),
  };
}

function toUserRoleDoc(row: UserRole): UserRoleDoc {
  return {
    id: `${row.userId}:${row.roleId}`,
    userId: row.userId,
    roleId: row.roleId,
    tenantId: row.tenantId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toUserTokenDoc(row: UserToken): UserTokenDoc {
  return {
    id: row.id,
    userId: row.userId,
    tenantId: row.tenantId,
    platformUserId: row.platformUserId,
    type: row.type,
    tokenHash: row.tokenHash,
    expiresAt: row.expiresAt.toISOString(),
    usedAt: iso(row.usedAt),
    rawToken: row.rawToken,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toRefreshTokenDoc(row: RefreshToken): RefreshTokenDoc {
  return {
    id: row.id,
    userId: row.userId,
    tenantId: row.tenantId,
    platformUserId: row.platformUserId,
    tokenHash: row.tokenHash,
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: iso(row.revokedAt),
    rememberSession: row.rememberSession,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toOutboxEventDoc(row: OutboxEvent): OutboxEventDoc {
  return {
    id: row.id,
    tenantId: row.tenantId,
    aggregateType: row.aggregateType as OutboxEventDoc['aggregateType'],
    aggregateId: row.aggregateId,
    type: row.type as OutboxEventDoc['type'],
    payloadJson: JSON.stringify(row.payload),
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Extracts RLS settings from the lock key used by the Google OAuth services.
 *  - `reg:<email>`                → pre-auth email lookup for onboarding
 *  - `google-login:<userId>`      → seller-scoped session update
 *  - `google-link:<userId>`       → seller-scoped account link
 */
function lockKeyContext(lockKey: string): GoogleLoginRlsIdentity & {
  sellerUserId: string;
  action?: string;
} {
  if (lockKey.startsWith('reg:')) {
    return {
      email: lockKey.slice('reg:'.length),
      sellerUserId: '',
      action: 'auth.google_oauth.onboarding',
    };
  }
  for (const prefix of ['google-login:', 'google-link:']) {
    if (lockKey.startsWith(prefix)) {
      return { sellerUserId: lockKey.slice(prefix.length) };
    }
  }
  return { sellerUserId: '' };
}

/**
 * C11 — Prisma-backed `ContentPersistence` for the Google OAuth feature.
 *
 * The domain services use predicate-based collection reads; this adapter keeps
 * that contract by loading the RLS-visible slice of each table (bounded) and
 * applying the predicate in memory. Every read runs inside a transaction that
 * first applies the Google OAuth RLS settings (`app.login_email`,
 * `app.login_google_sub`, `app.actor_scope`, `app.seller_user`,
 * `app.current_tenant`, `app.orca_action`), matching
 * `scripts/sql/00-rls-bootstrap.sql`.
 *
 * Mutations are mapped explicitly to Prisma delegates; `version` is persisted
 * so `assertRevision` remains a real optimistic lock. Soft deletes are honored
 * by the predicates and never filtered here.
 */
@Injectable()
export class PrismaGoogleOAuthPersistence implements ContentPersistence {
  constructor(
    private readonly db: PrismaService,
    @Optional()
    private readonly identity: GoogleLoginRlsIdentity = {},
    @Optional()
    private readonly tx?: Prisma.TransactionClient,
  ) {}

  /** Returns a persistence bound to the verified Google identity (pre-auth). */
  forLoginIdentity(identity: GoogleLoginRlsIdentity): ContentPersistence {
    return new PrismaGoogleOAuthPersistence(this.db, identity, this.tx);
  }

  collection<K extends keyof CollectionMap>(
    name: K,
  ): CollectionPort<CollectionMap[K]> {
    return new PrismaCollectionPort<K>(this, name);
  }

  async runInTransaction<R>(
    lockKey: string,
    fn: (tx: ContentPersistence) => Promise<R>,
  ): Promise<R> {
    if (this.tx) {
      return fn(this);
    }
    const context = lockKeyContext(lockKey);
    return this.db.$transaction(async (transaction) => {
      await this.applyRlsSettings(transaction, {
        email: this.identity.email ?? context.email,
        googleSub: this.identity.googleSub ?? context.googleSub,
        tenantId: this.identity.tenantId ?? context.tenantId,
        sellerUserId: this.identity.sellerUserId ?? context.sellerUserId,
        taxId: this.identity.taxId ?? context.taxId,
        action: context.action,
      });
      return fn(
        new PrismaGoogleOAuthPersistence(this.db, this.identity, transaction),
      );
    });
  }

  async readAll<K extends keyof CollectionMap>(
    name: K,
  ): Promise<readonly CollectionMap[K][]> {
    if (this.tx) {
      return this.readWith(this.tx, name);
    }
    return this.db.$transaction(async (transaction) => {
      await this.applyRlsSettings(transaction, {
        email: this.identity.email,
        googleSub: this.identity.googleSub,
        tenantId: this.identity.tenantId,
        sellerUserId: this.identity.sellerUserId ?? '',
        taxId: this.identity.taxId,
      });
      return this.readWith(transaction, name);
    });
  }

  async insert<K extends keyof CollectionMap>(
    name: K,
    doc: CollectionMap[K],
  ): Promise<CollectionMap[K]> {
    return this.writeWith(name, (client) => this.create(client, name, doc));
  }

  async update<K extends keyof CollectionMap>(
    name: K,
    id: string,
    next: CollectionMap[K],
  ): Promise<CollectionMap[K]> {
    return this.writeWith(name, (client) => this.patch(client, name, id, next));
  }

  private async writeWith<R>(
    name: CollectionName,
    operation: (client: Prisma.TransactionClient) => Promise<R>,
  ): Promise<R> {
    if (this.tx) {
      return operation(this.tx);
    }
    return this.db.$transaction(async (transaction) => {
      await this.applyRlsSettings(transaction, {
        email: this.identity.email,
        googleSub: this.identity.googleSub,
        tenantId: this.identity.tenantId,
        sellerUserId: this.identity.sellerUserId ?? '',
        taxId: this.identity.taxId,
      });
      return operation(transaction);
    });
  }

  private async readWith<K extends keyof CollectionMap>(
    client: PrismaClientLike,
    name: K,
  ): Promise<readonly CollectionMap[K][]> {
    switch (name) {
      case COLLECTIONS.USERS: {
        const rows = await client.user.findMany({
          take: MAX_COLLECTION_SCAN,
        });
        return rows.map(toUserDoc) as unknown as readonly CollectionMap[K][];
      }
      case COLLECTIONS.PLATFORM_USERS: {
        const rows = await client.platformUser.findMany({
          take: MAX_COLLECTION_SCAN,
        });
        return rows.map(
          toPlatformUserDoc,
        ) as unknown as readonly CollectionMap[K][];
      }
      case COLLECTIONS.TENANTS: {
        const rows = await client.tenant.findMany({
          take: MAX_COLLECTION_SCAN,
        });
        return rows.map(toTenantDoc) as unknown as readonly CollectionMap[K][];
      }
      case COLLECTIONS.TENANT_SETTINGS: {
        const rows = await client.tenantSetting.findMany({
          take: MAX_COLLECTION_SCAN,
        });
        return rows.map(
          toTenantSettingDoc,
        ) as unknown as readonly CollectionMap[K][];
      }
      case COLLECTIONS.ROLES: {
        const rows = await client.role.findMany({
          take: MAX_COLLECTION_SCAN,
          include: { permissions: { include: { permission: true } } },
        });
        return rows.map(toRoleDoc) as unknown as readonly CollectionMap[K][];
      }
      case COLLECTIONS.USER_ROLES: {
        const rows = await client.userRole.findMany({
          take: MAX_COLLECTION_SCAN,
        });
        return rows.map(
          toUserRoleDoc,
        ) as unknown as readonly CollectionMap[K][];
      }
      case COLLECTIONS.USER_TOKENS: {
        const rows = await client.userToken.findMany({
          take: MAX_COLLECTION_SCAN,
        });
        return rows.map(
          toUserTokenDoc,
        ) as unknown as readonly CollectionMap[K][];
      }
      case COLLECTIONS.REFRESH_TOKENS: {
        const rows = await client.refreshToken.findMany({
          take: MAX_COLLECTION_SCAN,
        });
        return rows.map(
          toRefreshTokenDoc,
        ) as unknown as readonly CollectionMap[K][];
      }
      case COLLECTIONS.OUTBOX_EVENTS: {
        const rows = await client.outboxEvent.findMany({
          take: MAX_COLLECTION_SCAN,
        });
        return rows.map(
          toOutboxEventDoc,
        ) as unknown as readonly CollectionMap[K][];
      }
      default: {
        const exhaustive: never = name;
        throw new Error(`Unsupported collection ${String(exhaustive)}`);
      }
    }
  }

  private async create<K extends keyof CollectionMap>(
    client: Prisma.TransactionClient,
    name: K,
    doc: CollectionMap[K],
  ): Promise<CollectionMap[K]> {
    switch (name) {
      case COLLECTIONS.USERS: {
        const user = doc as UserDoc;
        await this.setCurrentTenant(client, user.tenantId);
        const row = await client.user.create({
          data: {
            id: user.id,
            tenantId: user.tenantId,
            email: user.email,
            passwordHash: user.passwordHash,
            googleSub: user.googleSub,
            version: user.version,
            fullName: user.fullName,
            phone: user.phone,
            avatarUrl: user.avatarUrl,
            status: user.status,
            emailVerifiedAt: date(user.emailVerifiedAt),
            lastLoginAt: date(user.lastLoginAt),
            createdAt: new Date(user.createdAt),
            updatedAt: new Date(user.updatedAt),
            deletedAt: date(user.deletedAt),
          },
        });
        return toUserDoc(row) as unknown as CollectionMap[K];
      }
      case COLLECTIONS.PLATFORM_USERS: {
        const user = doc as PlatformUserDoc;
        const row = await client.platformUser.create({
          data: {
            id: user.id,
            email: user.email,
            passwordHash: user.passwordHash,
            fullName: user.fullName,
            phone: user.phone,
            avatarUrl: user.avatarUrl,
            status: user.status,
            createdAt: new Date(user.createdAt),
            updatedAt: new Date(user.updatedAt),
            deletedAt: date(user.deletedAt),
          },
        });
        return toPlatformUserDoc(row) as unknown as CollectionMap[K];
      }
      case COLLECTIONS.TENANTS: {
        const tenant = doc as TenantDoc;
        const row = await client.tenant.create({
          data: {
            id: tenant.id,
            name: tenant.name,
            slug: tenant.slug,
            status: tenant.status,
            serviceStatus: tenant.serviceStatus,
            createdAt: new Date(tenant.createdAt),
            updatedAt: new Date(tenant.updatedAt),
            deletedAt: date(tenant.deletedAt),
          },
        });
        await this.setCurrentTenant(client, row.id);
        return toTenantDoc(row) as unknown as CollectionMap[K];
      }
      case COLLECTIONS.TENANT_SETTINGS: {
        const setting = doc as TenantSettingDoc;
        await this.setCurrentTenant(client, setting.tenantId);
        const row = await client.tenantSetting.create({
          data: {
            id: setting.id,
            tenantId: setting.tenantId,
            key: setting.key,
            value: setting.value,
            createdAt: new Date(setting.createdAt),
            updatedAt: new Date(setting.updatedAt),
            deletedAt: date(setting.deletedAt),
          },
        });
        return toTenantSettingDoc(row) as unknown as CollectionMap[K];
      }
      case COLLECTIONS.ROLES: {
        const role = doc as RoleDoc;
        const row = await client.role.create({
          data: {
            id: role.id,
            code: role.code,
            name: role.name,
            description: role.description,
            deletedAt: date(role.deletedAt),
          },
          include: { permissions: { include: { permission: true } } },
        });
        return toRoleDoc(row) as unknown as CollectionMap[K];
      }
      case COLLECTIONS.USER_ROLES: {
        const link = doc as UserRoleDoc;
        await this.setCurrentTenant(client, link.tenantId);
        const row = await client.userRole.create({
          data: {
            userId: link.userId,
            roleId: link.roleId,
            tenantId: link.tenantId,
            createdAt: new Date(link.createdAt),
            updatedAt: new Date(link.updatedAt),
          },
        });
        return toUserRoleDoc(row) as unknown as CollectionMap[K];
      }
      case COLLECTIONS.USER_TOKENS: {
        const token = doc as UserTokenDoc;
        await this.setCurrentTenant(client, token.tenantId);
        const row = await client.userToken.create({
          data: {
            id: token.id,
            userId: token.userId,
            tenantId: token.tenantId,
            platformUserId: token.platformUserId,
            type: token.type,
            tokenHash: token.tokenHash,
            expiresAt: new Date(token.expiresAt),
            usedAt: date(token.usedAt),
            rawToken: token.rawToken,
            createdAt: new Date(token.createdAt),
            updatedAt: new Date(token.updatedAt),
          },
        });
        return toUserTokenDoc(row) as unknown as CollectionMap[K];
      }
      case COLLECTIONS.REFRESH_TOKENS: {
        const token = doc as RefreshTokenDoc;
        await this.setCurrentTenant(client, token.tenantId);
        const row = await client.refreshToken.create({
          data: {
            id: token.id,
            userId: token.userId,
            tenantId: token.tenantId,
            platformUserId: token.platformUserId,
            tokenHash: token.tokenHash,
            expiresAt: new Date(token.expiresAt),
            revokedAt: date(token.revokedAt),
            rememberSession: token.rememberSession,
            createdAt: new Date(token.createdAt),
            updatedAt: new Date(token.updatedAt),
          },
        });
        return toRefreshTokenDoc(row) as unknown as CollectionMap[K];
      }
      case COLLECTIONS.OUTBOX_EVENTS: {
        const event = doc as OutboxEventDoc;
        await this.setCurrentTenant(client, event.tenantId);
        // RLS allows tenant INSERT but blocks SELECT on outbox_events, so a
        // plain `create()` (INSERT ... RETURNING *) would be rejected.
        await client.outboxEvent.createMany({
          data: [
            {
              id: event.id,
              tenantId: event.tenantId,
              aggregateType: event.aggregateType,
              aggregateId: event.aggregateId,
              type: event.type,
              payload: JSON.parse(event.payloadJson) as Prisma.InputJsonValue,
              createdAt: new Date(event.createdAt),
              updatedAt: new Date(event.createdAt),
            },
          ],
        });
        return doc;
      }
      default: {
        const exhaustive: never = name;
        throw new Error(`Unsupported collection ${String(exhaustive)}`);
      }
    }
  }

  private async patch<K extends keyof CollectionMap>(
    client: Prisma.TransactionClient,
    name: K,
    id: string,
    next: CollectionMap[K],
  ): Promise<CollectionMap[K]> {
    if (name === COLLECTIONS.USERS) {
      const user = next as UserDoc;
      await this.setCurrentTenant(client, user.tenantId);
      const row = await client.user.update({
        where: { id },
        data: {
          email: user.email,
          passwordHash: user.passwordHash,
          googleSub: user.googleSub,
          version: user.version,
          fullName: user.fullName,
          phone: user.phone,
          avatarUrl: user.avatarUrl,
          status: user.status,
          emailVerifiedAt: date(user.emailVerifiedAt),
          lastLoginAt: date(user.lastLoginAt),
          updatedAt: new Date(user.updatedAt),
          deletedAt: date(user.deletedAt),
        },
      });
      return toUserDoc(row) as unknown as CollectionMap[K];
    }

    if (name === COLLECTIONS.USER_TOKENS) {
      const token = next as UserTokenDoc;
      await this.setCurrentTenant(client, token.tenantId);
      const row = await client.userToken.update({
        where: { id },
        data: {
          usedAt: date(token.usedAt),
          rawToken: token.rawToken,
          updatedAt: new Date(token.updatedAt),
        },
      });
      return toUserTokenDoc(row) as unknown as CollectionMap[K];
    }

    if (name === COLLECTIONS.REFRESH_TOKENS) {
      const token = next as RefreshTokenDoc;
      await this.setCurrentTenant(client, token.tenantId);
      const row = await client.refreshToken.update({
        where: { id },
        data: {
          revokedAt: date(token.revokedAt),
          updatedAt: new Date(token.updatedAt),
        },
      });
      return toRefreshTokenDoc(row) as unknown as CollectionMap[K];
    }

    if (name === COLLECTIONS.TENANTS) {
      const tenant = next as TenantDoc;
      await this.setCurrentTenant(client, tenant.id);
      const row = await client.tenant.update({
        where: { id },
        data: {
          name: tenant.name,
          slug: tenant.slug,
          status: tenant.status,
          serviceStatus: tenant.serviceStatus,
          updatedAt: new Date(tenant.updatedAt),
          deletedAt: date(tenant.deletedAt),
        },
      });
      return toTenantDoc(row) as unknown as CollectionMap[K];
    }

    if (name === COLLECTIONS.TENANT_SETTINGS) {
      const setting = next as TenantSettingDoc;
      await this.setCurrentTenant(client, setting.tenantId);
      const row = await client.tenantSetting.update({
        where: { id },
        data: {
          key: setting.key,
          value: setting.value,
          updatedAt: new Date(setting.updatedAt),
          deletedAt: date(setting.deletedAt),
        },
      });
      return toTenantSettingDoc(row) as unknown as CollectionMap[K];
    }

    throw new GoogleOAuthDomainError(
      400,
      'AUTH.UNSUPPORTED_COLLECTION_UPDATE',
      `Collection ${String(name)} does not support updates.`,
    );
  }

  /**
   * Binds the transaction-local tenant. Required before touching tenant-owned
   * tables because ORCA RLS policies compare `app.current_tenant` with
   * `tenant_id`. The onboarding flow must re-bind right after inserting the
   * new `tenants` row.
   */
  private async setCurrentTenant(
    client: Prisma.TransactionClient,
    tenantId: string | null | undefined,
  ): Promise<void> {
    const value = tenantId?.trim() ?? '';
    if (value.length === 0) return;
    await client.$executeRaw`SELECT set_config('app.current_tenant', ${value}, true)`;
  }

  private async applyRlsSettings(
    transaction: Prisma.TransactionClient,
    settings: GoogleLoginRlsIdentity & {
      sellerUserId: string;
      action?: string;
    },
  ): Promise<void> {
    const email = settings.email?.trim().toLowerCase() ?? '';
    const googleSub = settings.googleSub?.trim() ?? '';
    const tenantId = settings.tenantId ?? '';
    const sellerUserId = settings.sellerUserId;
    const taxId = settings.taxId?.trim() ?? '';
    const actorScope = sellerUserId.length > 0 ? 'TENANT' : '';
    const action =
      settings.action ??
      (sellerUserId.length > 0
        ? 'auth.google_oauth.update'
        : 'auth.google_oauth.read');

    // Keep parameter positions [1..8] stable for existing unit assertions and
    // append `app.login_tax_id` at the end.
    await transaction.$queryRaw`SELECT
      set_config('app.login_email', ${email}, true),
      set_config('app.login_google_sub', ${googleSub}, true),
      set_config('app.actor_scope', ${actorScope}, true),
      set_config('app.seller_user', ${sellerUserId}, true),
      set_config('app.current_tenant', ${tenantId}, true),
      set_config('app.orca_action', ${action}, true),
      set_config('app.is_platform_admin', 'false', true),
      set_config('app.is_worker', 'false', true),
      set_config('app.login_tax_id', ${taxId}, true)`;
  }
}

class PrismaCollectionPort<K extends keyof CollectionMap>
  implements CollectionPort<CollectionMap[K]>
{
  constructor(
    private readonly persistence: PrismaGoogleOAuthPersistence,
    private readonly name: K,
  ) {}

  async findById(id: string): Promise<CollectionMap[K] | null> {
    const docs = await this.persistence.readAll(this.name);
    return docs.find((doc) => doc.id === id) ?? null;
  }

  async findOne(
    predicate: (doc: CollectionMap[K]) => boolean,
  ): Promise<CollectionMap[K] | null> {
    const docs = await this.persistence.readAll(this.name);
    return docs.find((doc) => predicate(doc)) ?? null;
  }

  async findMany(
    predicate: (doc: CollectionMap[K]) => boolean,
  ): Promise<readonly CollectionMap[K][]> {
    const docs = await this.persistence.readAll(this.name);
    return docs.filter((doc) => predicate(doc));
  }

  async insert(doc: CollectionMap[K]): Promise<CollectionMap[K]> {
    return this.persistence.insert(this.name, doc);
  }

  async update(
    id: string,
    updater: (current: CollectionMap[K]) => CollectionMap[K],
  ): Promise<CollectionMap[K]> {
    const current = await this.findById(id);
    if (!current) {
      throw new GoogleOAuthDomainError(
        404,
        'AUTH.DOCUMENT_NOT_FOUND',
        `Document ${id} does not exist.`,
      );
    }
    return this.persistence.update(this.name, id, updater(current));
  }

  async updateMany(
    predicate: (doc: CollectionMap[K]) => boolean,
    updater: (current: CollectionMap[K]) => CollectionMap[K],
  ): Promise<number> {
    const docs = await this.persistence.readAll(this.name);
    const matching = docs.filter((doc) => predicate(doc));
    for (const doc of matching) {
      await this.persistence.update(this.name, doc.id, updater(doc));
    }
    return matching.length;
  }
}
