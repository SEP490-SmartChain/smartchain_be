import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import { PrismaService } from '@smartchain/db';

import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import {
  PASSWORD_RESET_DELIVERY_SUPPRESSED,
  passwordResetStateConflict,
} from '../domain/password-reset.errors';
import type {
  RedeemPasswordInput,
  ResetCommand,
  ResetOwner,
  ResetPreparation,
  ResetPrepared,
  ResetRecipient,
  TokenLookupResult,
} from '../domain/password-reset.types';
import { PasswordResetRepository } from './password-reset.repository';

@Injectable()
export class PrismaPasswordResetRepository extends PasswordResetRepository {
  constructor(
    private readonly db: PrismaService,
    private readonly crypto: PasswordResetCrypto,
  ) {
    super();
  }

  override async findTarget(email: string): Promise<ResetOwner | null> {
    const normalized = email.trim().toLowerCase();
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.login_email', ${normalized}, true)`;
      const users = await tx.user.findMany({
        where: {
          email: { equals: normalized, mode: 'insensitive' },
          deletedAt: null,
        },
        select: { id: true, tenantId: true },
        take: 2,
      });

      if (users.length !== 1) {
        return null;
      }

      const user = users[0];
      if (!user) {
        return null;
      }
      return {
        userId: user.id,
        tenantId: user.tenantId,
      };
    });
  }

  override async prepare(input: ResetPreparation): Promise<ResetPrepared> {
    const { command, tokenHash, expiresAt, now } = input;
    const { tenantId, userId } = command.target;

    return this.db.withTenant(tenantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'password-reset:' + command.deliveryId}))`;

      const existingToken = await tx.userToken.findFirst({
        where: {
          id: command.deliveryId,
          tenantId,
          type: 'PASSWORD_RESET',
        },
      });

      const existingEvent = await tx.outboxEvent.findFirst({
        where: {
          id: command.deliveryId,
          tenantId,
          type: 'user.password_reset_requested',
        },
      });

      if (existingToken && existingEvent) {
        if (existingToken.userId !== userId) {
          throw passwordResetStateConflict('Token owner mismatch.');
        }
        if (existingToken.tokenHash !== tokenHash) {
          throw passwordResetStateConflict('Token hash mismatch.');
        }

        if (existingEvent.status === 'PUBLISHED') {
          return { outcome: 'published' };
        }
        if (existingEvent.status === 'FAILED') {
          return { outcome: 'failed' };
        }

        if (existingToken.usedAt !== null || existingToken.expiresAt <= now) {
          await tx.outboxEvent.updateMany({
            where: {
              id: command.deliveryId,
              tenantId,
              status: 'PENDING',
            },
            data: {
              status: 'FAILED',
              lastError: PASSWORD_RESET_DELIVERY_SUPPRESSED,
            },
          });
          return { outcome: 'suppressed' };
        }

        const user = await tx.user.findFirst({
          where: { id: userId, tenantId, deletedAt: null },
          include: { tenant: true },
        });

        if (
          !user ||
          user.status !== 'ACTIVE' ||
          user.tenant.status !== 'ACTIVE' ||
          user.tenant.deletedAt !== null ||
          this.crypto.emailDigest(user.email) !== command.selectorDigest
        ) {
          await tx.outboxEvent.updateMany({
            where: {
              id: command.deliveryId,
              tenantId,
              status: 'PENDING',
            },
            data: {
              status: 'FAILED',
              lastError: PASSWORD_RESET_DELIVERY_SUPPRESSED,
            },
          });
          return { outcome: 'suppressed' };
        }

        return {
          outcome: 'ready',
          recipient: {
            userId: user.id,
            tenantId: user.tenantId,
            email: user.email,
          },
        };
      }

      if (existingToken || existingEvent) {
        throw passwordResetStateConflict(
          'Inconsistent delivery state: partial record exists.',
        );
      }

      const user = await tx.user.findFirst({
        where: { id: userId, tenantId, deletedAt: null },
        include: { tenant: true },
      });

      if (
        !user ||
        user.status !== 'ACTIVE' ||
        user.tenant.status !== 'ACTIVE' ||
        user.tenant.deletedAt !== null
      ) {
        return { outcome: 'suppressed' };
      }

      if (this.crypto.emailDigest(user.email) !== command.selectorDigest) {
        return { outcome: 'suppressed' };
      }

      if (now >= expiresAt) {
        return { outcome: 'suppressed' };
      }

      await tx.userToken.create({
        data: {
          id: command.deliveryId,
          tenantId,
          userId,
          type: 'PASSWORD_RESET',
          tokenHash,
          expiresAt,
          usedAt: null,
        },
      });

      await tx.outboxEvent.create({
        data: {
          id: command.deliveryId,
          tenantId,
          aggregateType: 'user',
          aggregateId: userId,
          type: 'user.password_reset_requested',
          payload: {
            version: 1,
            deliveryId: command.deliveryId,
            requestId: command.requestId,
            selectorDigest: command.selectorDigest,
            requestedAt: command.requestedAt,
          },
          status: 'PENDING',
          availableAt: now,
        },
      });

      return {
        outcome: 'ready',
        recipient: {
          userId: user.id,
          tenantId: user.tenantId,
          email: user.email,
        },
      };
    });
  }

  override async loadReadyRecipient(
    command: ResetCommand & { readonly target: ResetOwner },
    now: Date,
  ): Promise<ResetRecipient | null> {
    const { tenantId, userId } = command.target;
    return this.db.withTenant(tenantId, async (tx) => {
      const token = await tx.userToken.findFirst({
        where: {
          id: command.deliveryId,
          tenantId,
          userId,
          type: 'PASSWORD_RESET',
        },
      });

      if (!token || token.usedAt !== null || token.expiresAt <= now) {
        return null;
      }

      const event = await tx.outboxEvent.findFirst({
        where: {
          id: command.deliveryId,
          tenantId,
          type: 'user.password_reset_requested',
        },
      });

      if (!event || event.status !== 'PENDING') {
        return null;
      }

      const user = await tx.user.findFirst({
        where: { id: userId, tenantId, deletedAt: null },
        include: { tenant: true },
      });

      if (
        !user ||
        user.status !== 'ACTIVE' ||
        user.tenant.status !== 'ACTIVE' ||
        user.tenant.deletedAt !== null
      ) {
        return null;
      }

      if (this.crypto.emailDigest(user.email) !== command.selectorDigest) {
        return null;
      }

      return {
        userId: user.id,
        tenantId: user.tenantId,
        email: user.email,
      };
    });
  }

  override async markPublished(
    owner: ResetOwner,
    deliveryId: string,
    now: Date,
  ): Promise<void> {
    await this.db.withTenant(owner.tenantId, async (tx) => {
      await tx.outboxEvent.updateMany({
        where: {
          id: deliveryId,
          tenantId: owner.tenantId,
          type: 'user.password_reset_requested',
          status: 'PENDING',
        },
        data: {
          status: 'PUBLISHED',
          publishedAt: now,
        },
      });
    });
  }

  override async recordFailure(
    owner: ResetOwner,
    deliveryId: string,
    code: string,
    isFinal: boolean,
    now: Date,
  ): Promise<void> {
    void now;
    await this.db.withTenant(owner.tenantId, async (tx) => {
      await tx.outboxEvent.updateMany({
        where: {
          id: deliveryId,
          tenantId: owner.tenantId,
          type: 'user.password_reset_requested',
          status: 'PENDING',
        },
        data: {
          lastError: code,
          attempts: { increment: 1 },
          ...(isFinal ? { status: 'FAILED' } : {}),
        },
      });
    });
  }

  override async findTokenForRedemption(
    deliveryId: string,
  ): Promise<TokenLookupResult | null> {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.reset_token_id', ${deliveryId}, true)`;
      const token = await tx.userToken.findFirst({
        where: {
          id: deliveryId,
          type: 'PASSWORD_RESET',
        },
      });

      if (!token) {
        return null;
      }

      await tx.$executeRaw`SELECT set_config('app.current_tenant', ${token.tenantId}, true)`;
      const user = await tx.user.findFirst({
        where: {
          id: token.userId,
          tenantId: token.tenantId,
        },
        include: {
          tenant: true,
        },
      });

      if (!user) {
        return null;
      }

      return {
        id: token.id,
        userId: token.userId,
        tenantId: token.tenantId,
        tokenHash: token.tokenHash,
        expiresAt: token.expiresAt,
        usedAt: token.usedAt,
        user: {
          id: user.id,
          email: user.email,
          status: user.status,
          deletedAt: user.deletedAt,
          tenant: {
            id: user.tenant.id,
            status: user.tenant.status,
            deletedAt: user.tenant.deletedAt,
          },
        },
      };
    });
  }

  override async redeemPassword(input: RedeemPasswordInput): Promise<void> {
    const { deliveryId, tenantId, userId, newPasswordHash, now } = input;
    await this.db.withTenant(tenantId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'password-reset:' + deliveryId}))`;

      await tx.user.update({
        where: { id: userId, tenantId },
        data: {
          passwordHash: newPasswordHash,
          updatedAt: now,
        },
      });

      await tx.userToken.update({
        where: { id: deliveryId, tenantId },
        data: {
          usedAt: now,
          updatedAt: now,
        },
      });

      await tx.refreshToken.updateMany({
        where: {
          userId,
          tenantId,
          revokedAt: null,
        },
        data: {
          revokedAt: now,
        },
      });

      await tx.outboxEvent.create({
        data: {
          id: randomUUID(),
          tenantId,
          aggregateType: 'user',
          aggregateId: userId,
          type: 'user.password_reset_confirmed',
          payload: {
            userId,
            deliveryId,
            confirmedAt: now.toISOString(),
          },
          status: 'PENDING',
          availableAt: now,
        },
      });
    });
  }
}
