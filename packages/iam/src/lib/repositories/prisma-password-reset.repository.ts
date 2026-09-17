import { Injectable } from '@nestjs/common';

import { PrismaService } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';

import { PasswordHasher } from '../adapters/password-hasher';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import { passwordResetUnavailable } from '../domain/password-reset.errors';
import type {
  ConsumeResetTokenInput,
  ConsumeResetTokenResult,
  ResetOwner,
  ResetTokenInput,
  ResetTokenResult,
} from '../domain/password-reset.types';
import { PasswordResetRepository } from './password-reset.repository';

const PRISMA_TRANSIENT_ERROR_CODES = new Set([
  'P1001', // Can't reach database server
  'P1002', // Database server timed out
  'P1008', // Operations timed out
  'P1017', // Server closed connection
  'P2024', // Timed out fetching a new connection from pool
  'P2034', // Write conflict or deadlock
]);

function wrapPrismaError(err: unknown): unknown {
  if (err instanceof ApplicationError) {
    return err;
  }
  if (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    typeof (err as { code: unknown }).code === 'string' &&
    PRISMA_TRANSIENT_ERROR_CODES.has((err as { code: string }).code)
  ) {
    return passwordResetUnavailable(err);
  }
  return err;
}

@Injectable()
export class PrismaPasswordResetRepository extends PasswordResetRepository {
  constructor(
    private readonly db: PrismaService,
    private readonly crypto: PasswordResetCrypto,
    private readonly hasher: PasswordHasher,
  ) {
    super();
  }

  override async findTarget(email: string): Promise<ResetOwner | null> {
    const normalized = email.trim().toLowerCase();
    try {
      return await this.db.$transaction(async (tx) => {
        // Exact email discovery is the only pre-authentication tenant read allowed by RLS.
        await tx.$executeRaw`SELECT set_config('app.login_email', ${normalized}, true)`;
        const users = await tx.user.findMany({
          where: {
            email: { equals: normalized, mode: 'insensitive' },
            deletedAt: null,
          },
          select: { id: true, tenantId: true },
          take: 2,
        });
        // platform_users has no tenant_id column, so RLS is never enabled on it
        // (see scripts/sql/00-rls-bootstrap.sql) — no set_config needed here.
        const admins = await tx.platformUser.findMany({
          where: {
            email: { equals: normalized, mode: 'insensitive' },
            deletedAt: null,
          },
          select: { id: true },
          take: 2,
        });

        if (users.length + admins.length !== 1) {
          return null;
        }
        if (users.length === 1 && users[0]) {
          return { userId: users[0].id, tenantId: users[0].tenantId };
        }
        const admin = admins[0];
        return admin ? { userId: admin.id, tenantId: null } : null;
      });
    } catch (err) {
      throw wrapPrismaError(err);
    }
  }

  override async createResetToken(
    input: ResetTokenInput,
  ): Promise<ResetTokenResult> {
    const { owner, deliveryId, tokenHash, expiresAt, selectorDigest } = input;
    try {
      if (owner.tenantId === null) {
        return await this.db.withPlatformUser(owner.userId, async (tx) => {
          const admin = await tx.platformUser.findFirst({
            where: { id: owner.userId, deletedAt: null },
            select: { email: true, status: true },
          });

          if (
            !admin ||
            admin.status !== 'ACTIVE' ||
            this.crypto.emailDigest(admin.email) !== selectorDigest
          ) {
            return { outcome: 'suppressed' };
          }

          const existing = await tx.userToken.findUnique({
            where: { id: deliveryId },
            select: { id: true },
          });
          if (existing) {
            return { outcome: 'exists', email: admin.email };
          }

          await tx.userToken.create({
            data: {
              id: deliveryId,
              platformUserId: owner.userId,
              type: 'PASSWORD_RESET',
              tokenHash,
              expiresAt,
            },
          });

          return { outcome: 'created', email: admin.email };
        });
      }

      const tenantId = owner.tenantId;
      return await this.db.withTenant(tenantId, async (tx) => {
        const user = await tx.user.findFirst({
          where: {
            id: owner.userId,
            tenantId,
            deletedAt: null,
          },
          select: {
            email: true,
            status: true,
            tenant: { select: { status: true, deletedAt: true } },
          },
        });

        if (
          !user ||
          user.status !== 'ACTIVE' ||
          user.tenant.status !== 'ACTIVE' ||
          user.tenant.deletedAt !== null ||
          this.crypto.emailDigest(user.email) !== selectorDigest
        ) {
          return { outcome: 'suppressed' };
        }

        const existing = await tx.userToken.findUnique({
          where: { id: deliveryId },
          select: { id: true },
        });
        if (existing) {
          return { outcome: 'exists', email: user.email };
        }

        await tx.userToken.create({
          data: {
            id: deliveryId,
            tenantId,
            userId: owner.userId,
            type: 'PASSWORD_RESET',
            tokenHash,
            expiresAt,
          },
        });

        return { outcome: 'created', email: user.email };
      });
    } catch (err) {
      throw wrapPrismaError(err);
    }
  }

  override async consumeResetToken(
    input: ConsumeResetTokenInput,
  ): Promise<ConsumeResetTokenResult> {
    const { tokenHash, newPassword, now } = input;
    try {
      const found = await this.db.$transaction(async (tx) => {
        // Pre-authentication token discovery, mirroring app.login_email lookup.
        await tx.$executeRaw`SELECT set_config('app.reset_token_hash', ${tokenHash}, true)`;
        return tx.userToken.findFirst({
          where: { tokenHash, type: 'PASSWORD_RESET' },
          select: {
            id: true,
            userId: true,
            tenantId: true,
            platformUserId: true,
            usedAt: true,
            expiresAt: true,
          },
        });
      });
      // Re-checked at the application level rather than trusted to RLS alone:
      // password_reset_token_lookup normally hides an already-used/expired row,
      // but that policy only has effect where RLS is actually enabled/enforced.
      if (!found || found.usedAt !== null || found.expiresAt <= now) {
        return { outcome: 'invalid' };
      }

      if (found.tenantId === null) {
        const platformUserId = found.platformUserId as string;
        return await this.db.withPlatformUser(platformUserId, async (tx) => {
          const admin = await tx.platformUser.findFirst({
            where: { id: platformUserId, deletedAt: null },
            select: { passwordHash: true, status: true },
          });

          if (!admin || admin.status !== 'ACTIVE') {
            return { outcome: 'invalid' };
          }

          if (await this.hasher.verify(admin.passwordHash, newPassword)) {
            return { outcome: 'same_as_current' };
          }

          const claimed = await tx.userToken.updateMany({
            where: {
              id: found.id,
              platformUserId,
              usedAt: null,
              expiresAt: { gt: now },
            },
            data: { usedAt: now },
          });
          if (claimed.count !== 1) {
            return { outcome: 'invalid' };
          }

          await tx.platformUser.update({
            where: { id: platformUserId },
            data: { passwordHash: await this.hasher.hash(newPassword) },
          });

          await tx.userToken.updateMany({
            where: { platformUserId, type: 'PASSWORD_RESET', usedAt: null },
            data: { usedAt: now },
          });

          await tx.refreshToken.updateMany({
            where: { platformUserId, revokedAt: null },
            data: { revokedAt: now },
          });

          return { outcome: 'confirmed' };
        });
      }

      const tenantId = found.tenantId;
      const userId = found.userId as string;
      return await this.db.withTenant(tenantId, async (tx) => {
        const user = await tx.user.findFirst({
          where: {
            id: userId,
            tenantId,
            deletedAt: null,
          },
          select: {
            passwordHash: true,
            status: true,
            tenant: { select: { status: true, deletedAt: true } },
          },
        });

        if (
          !user ||
          user.status !== 'ACTIVE' ||
          user.tenant.status !== 'ACTIVE' ||
          user.tenant.deletedAt !== null
        ) {
          return { outcome: 'invalid' };
        }

        if (await this.hasher.verify(user.passwordHash, newPassword)) {
          return { outcome: 'same_as_current' };
        }

        const claimed = await tx.userToken.updateMany({
          where: {
            id: found.id,
            tenantId,
            usedAt: null,
            expiresAt: { gt: now },
          },
          data: { usedAt: now },
        });
        if (claimed.count !== 1) {
          return { outcome: 'invalid' };
        }

        await tx.user.update({
          where: { id: userId },
          data: { passwordHash: await this.hasher.hash(newPassword) },
        });

        await tx.userToken.updateMany({
          where: {
            userId,
            tenantId,
            type: 'PASSWORD_RESET',
            usedAt: null,
          },
          data: { usedAt: now },
        });

        await tx.refreshToken.updateMany({
          where: {
            userId,
            tenantId,
            revokedAt: null,
          },
          data: { revokedAt: now },
        });

        return { outcome: 'confirmed' };
      });
    } catch (err) {
      throw wrapPrismaError(err);
    }
  }

  override async verifyResetToken(
    tokenHash: string,
    now: Date,
  ): Promise<boolean> {
    try {
      const found = await this.db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.reset_token_hash', ${tokenHash}, true)`;
        return tx.userToken.findFirst({
          where: { tokenHash, type: 'PASSWORD_RESET' },
          select: {
            userId: true,
            tenantId: true,
            platformUserId: true,
            usedAt: true,
            expiresAt: true,
          },
        });
      });
      // Re-checked at the application level rather than trusted to RLS alone —
      // see the identical comment in consumeResetToken.
      if (!found || found.usedAt !== null || found.expiresAt <= now) {
        return false;
      }

      if (found.tenantId === null) {
        const platformUserId = found.platformUserId as string;
        return await this.db.withPlatformUser(platformUserId, async (tx) => {
          const admin = await tx.platformUser.findFirst({
            where: { id: platformUserId, deletedAt: null },
            select: { status: true },
          });
          return !!admin && admin.status === 'ACTIVE';
        });
      }

      const tenantId = found.tenantId;
      const userId = found.userId as string;
      return await this.db.withTenant(tenantId, async (tx) => {
        const user = await tx.user.findFirst({
          where: {
            id: userId,
            tenantId,
            deletedAt: null,
          },
          select: {
            status: true,
            tenant: { select: { status: true, deletedAt: true } },
          },
        });

        return (
          !!user &&
          user.status === 'ACTIVE' &&
          user.tenant.status === 'ACTIVE' &&
          user.tenant.deletedAt === null
        );
      });
    } catch (err) {
      throw wrapPrismaError(err);
    }
  }
}
