import { Injectable } from '@nestjs/common';

import { PrismaService } from '@smartchain/db';

import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import {
  PASSWORD_RESET_DELIVERY_SUPPRESSED,
  passwordResetStateConflict,
} from '../domain/password-reset.errors';
import type {
  ResetCommand,
  ResetOwner,
  ResetPreparation,
  ResetPrepared,
  ResetRecipient,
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

      const existingDelivery = await tx.passwordResetDelivery.findFirst({
        where: {
          id: command.deliveryId,
          tenantId,
        },
      });

      if (existingToken && existingDelivery) {
        if (existingToken.userId !== userId) {
          throw passwordResetStateConflict('Token owner mismatch.');
        }
        if (existingToken.tokenHash !== tokenHash) {
          throw passwordResetStateConflict('Token hash mismatch.');
        }

        if (existingDelivery.status === 'SENT') {
          return { outcome: 'sent' };
        }
        if (existingDelivery.status === 'FAILED') {
          return { outcome: 'failed' };
        }
        if (existingDelivery.status === 'SUPPRESSED') {
          return { outcome: 'suppressed' };
        }

        if (existingToken.usedAt !== null || existingToken.expiresAt <= now) {
          await tx.passwordResetDelivery.updateMany({
            where: {
              id: command.deliveryId,
              tenantId,
              status: 'PENDING',
            },
            data: {
              status: 'SUPPRESSED',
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
          await tx.passwordResetDelivery.updateMany({
            where: {
              id: command.deliveryId,
              tenantId,
              status: 'PENDING',
            },
            data: {
              status: 'SUPPRESSED',
              lastError: PASSWORD_RESET_DELIVERY_SUPPRESSED,
            },
          });
          return { outcome: 'suppressed' };
        }

        return { outcome: 'ready' };
      }

      if (existingToken || existingDelivery) {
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

      await tx.passwordResetDelivery.create({
        data: {
          id: command.deliveryId,
          tenantId,
          status: 'PENDING',
          failures: 0,
          createdAt: now,
          updatedAt: now,
        },
      });

      return { outcome: 'ready' };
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

      const delivery = await tx.passwordResetDelivery.findFirst({
        where: {
          id: command.deliveryId,
          tenantId,
        },
      });

      if (
        !delivery ||
        (delivery.status !== 'PENDING' && delivery.status !== 'SENDING')
      ) {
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

  override async claim(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
    now: Date,
  ): Promise<boolean> {
    return this.db.withTenant(owner.tenantId, async (tx) => {
      const count = await tx.$executeRaw`
        UPDATE password_reset_deliveries
        SET status = 'SENDING',
            lease_id = ${leaseId}::uuid,
            lease_expires_at = ${now}::timestamptz + interval '120 seconds',
            updated_at = ${now}::timestamptz
        WHERE id = ${deliveryId}::uuid
          AND tenant_id = ${owner.tenantId}::uuid
          AND (status = 'PENDING' OR (status = 'SENDING' AND lease_expires_at <= ${now}::timestamptz))
      `;
      return count === 1;
    });
  }

  override async markSent(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
    now: Date,
  ): Promise<boolean> {
    return this.db.withTenant(owner.tenantId, async (tx) => {
      const count = await tx.$executeRaw`
        UPDATE password_reset_deliveries
        SET status = 'SENT',
            sent_at = ${now}::timestamptz,
            lease_id = NULL,
            lease_expires_at = NULL,
            updated_at = ${now}::timestamptz
        WHERE id = ${deliveryId}::uuid
          AND tenant_id = ${owner.tenantId}::uuid
          AND status = 'SENDING'
          AND lease_id = ${leaseId}::uuid
      `;
      return count === 1;
    });
  }

  override async markSuppressed(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
    code: string,
  ): Promise<boolean> {
    return this.db.withTenant(owner.tenantId, async (tx) => {
      const count = await tx.$executeRaw`
        UPDATE password_reset_deliveries
        SET status = 'SUPPRESSED',
            last_error = ${code},
            lease_id = NULL,
            lease_expires_at = NULL,
            updated_at = NOW()
        WHERE id = ${deliveryId}::uuid
          AND tenant_id = ${owner.tenantId}::uuid
          AND status = 'SENDING'
          AND lease_id = ${leaseId}::uuid
      `;
      return count === 1;
    });
  }

  override async recordFailure(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
    code: string,
    isFinal: boolean,
  ): Promise<boolean> {
    return this.db.withTenant(owner.tenantId, async (tx) => {
      const count = await tx.$executeRaw`
        UPDATE password_reset_deliveries
        SET status = ${isFinal ? 'FAILED' : 'PENDING'}::"PasswordResetDeliveryStatus",
          failures = failures + 1,
          last_error = ${code},
          lease_id = NULL,
          lease_expires_at = NULL,
          updated_at = NOW()
        WHERE id = ${deliveryId}::uuid
          AND tenant_id = ${owner.tenantId}::uuid
          AND status = 'SENDING'
          AND lease_id = ${leaseId}::uuid
      `;
      return count === 1;
    });
  }
}
