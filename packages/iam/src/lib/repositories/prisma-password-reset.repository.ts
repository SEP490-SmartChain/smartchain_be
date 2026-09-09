import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { PrismaService } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';

import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import {
  PASSWORD_RESET_DELIVERY_SUPPRESSED,
  passwordResetStateConflict,
  passwordResetUnavailable,
} from '../domain/password-reset.errors';
import {
  LoadRecipientResult,
  PASSWORD_RESET_LEASE_SECONDS,
  PASSWORD_RESET_SMTP_DEADLINE_MS,
  PASSWORD_RESET_TTL_SECONDS,
  ResetClaimResult,
  ResetCommand,
  ResetOwner,
  ResetPreparation,
  ResetPrepared,
} from '../domain/password-reset.types';
import { PasswordResetRepository } from './password-reset.repository';

const PRISMA_TRANSIENT_ERROR_CODES = new Set([
  'P1001', // Can't reach database server
  'P1002', // Database server timed out
  'P1008', // Operations timed out
  'P1017', // Server closed connection
  'P2024', // Timed out fetching a new connection from pool
  'P2034', // Transaction failed due to write conflict or deadlock
]);

function wrapPrismaError(err: unknown): unknown {
  if (err instanceof ApplicationError) {
    return err;
  }
  if (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    typeof (err as { code: unknown }).code === 'string'
  ) {
    const code = (err as { code: string }).code;
    if (PRISMA_TRANSIENT_ERROR_CODES.has(code)) {
      return passwordResetUnavailable(err);
    }
  }
  return err;
}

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
    try {
      return await this.db.$transaction(async (tx) => {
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
    } catch (err) {
      throw wrapPrismaError(err);
    }
  }

  override async prepare(input: ResetPreparation): Promise<ResetPrepared> {
    const { command, tokenHash, expiresAt } = input;
    const { tenantId, userId } = command.target;

    try {
      return await this.db.withTenant(tenantId, async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'password-reset:' + command.deliveryId}))`;

        const [clockRow] = await tx.$queryRaw<Array<{ db_now: Date }>>`
          SELECT clock_timestamp() AS db_now
        `;
        const dbNow = clockRow?.db_now ?? new Date();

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
          const requestedAtMs = Date.parse(command.requestedAt);
          const expectedExpiresAtMs =
            requestedAtMs + PASSWORD_RESET_TTL_SECONDS * 1000;
          if (existingToken.expiresAt.getTime() !== expectedExpiresAtMs) {
            throw passwordResetStateConflict('Token expiresAt mismatch.');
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

          return { outcome: 'ready', expiresAt: existingToken.expiresAt };
        }

        if (existingToken || existingDelivery) {
          throw passwordResetStateConflict(
            'Inconsistent delivery state: partial record exists.',
          );
        }

        if (dbNow >= expiresAt) {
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
          user.tenant.deletedAt !== null
        ) {
          return { outcome: 'suppressed' };
        }

        if (this.crypto.emailDigest(user.email) !== command.selectorDigest) {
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
            createdAt: dbNow,
            updatedAt: dbNow,
          },
        });

        await tx.passwordResetDelivery.create({
          data: {
            id: command.deliveryId,
            tenantId,
            status: 'PENDING',
            failures: 0,
            createdAt: dbNow,
            updatedAt: dbNow,
          },
        });

        return { outcome: 'ready', expiresAt };
      });
    } catch (err) {
      throw wrapPrismaError(err);
    }
  }

  override async loadReadyRecipient(
    command: ResetCommand & { readonly target: ResetOwner },
    leaseId: string,
  ): Promise<LoadRecipientResult> {
    const { tenantId, userId } = command.target;
    try {
      return await this.db.withTenant(tenantId, async (tx) => {
        const rows = await tx.$queryRaw<
          Array<{
            delivery_status: string;
            delivery_lease_id: string | null;
            delivery_lease_expires_at: Date | null;
            db_now: Date;
            token_expires_at: Date;
            token_used_at: Date | null;
            token_hash: string;
            user_status: string | null;
            user_email: string | null;
            user_deleted_at: Date | null;
            tenant_status: string | null;
            tenant_deleted_at: Date | null;
          }>
        >`
          SELECT
            d.status AS delivery_status,
            d.lease_id AS delivery_lease_id,
            d.lease_expires_at AS delivery_lease_expires_at,
            clock_timestamp() AS db_now,
            t.expires_at AS token_expires_at,
            t.used_at AS token_used_at,
            t.token_hash AS token_hash,
            u.status AS user_status,
            u.email AS user_email,
            u.deleted_at AS user_deleted_at,
            tn.status AS tenant_status,
            tn.deleted_at AS tenant_deleted_at
          FROM password_reset_deliveries d
          JOIN user_tokens t ON t.id = d.id AND t.tenant_id = d.tenant_id AND t.type = 'PASSWORD_RESET'
          LEFT JOIN users u ON u.id = t.user_id AND u.tenant_id = t.tenant_id
          LEFT JOIN tenants tn ON tn.id = t.tenant_id
          WHERE d.id = ${command.deliveryId}::uuid
            AND d.tenant_id = ${tenantId}::uuid
            AND t.user_id = ${userId}::uuid
        `;

        if (rows.length !== 1) {
          throw passwordResetStateConflict(
            'Delivery or token record missing before SMTP dispatch.',
          );
        }

        const row = rows[0];
        if (!row) {
          throw passwordResetStateConflict(
            'Delivery or token record missing before SMTP dispatch.',
          );
        }

        if (
          row.delivery_status !== 'SENDING' ||
          row.delivery_lease_id !== leaseId
        ) {
          throw passwordResetStateConflict(
            'Delivery lease lost or invalid state before SMTP dispatch.',
          );
        }

        const expectedToken = this.crypto.issue(command);
        const expectedTokenHash = this.crypto.hash(expectedToken);
        if (row.token_hash !== expectedTokenHash) {
          throw passwordResetStateConflict(
            'Token hash mismatch before SMTP dispatch.',
          );
        }

        const dbNowMs = row.db_now.getTime();

        if (
          !row.delivery_lease_expires_at ||
          row.delivery_lease_expires_at.getTime() <= dbNowMs
        ) {
          throw passwordResetStateConflict(
            'Delivery lease expired before SMTP dispatch.',
          );
        }

        const leaseRemainingMs =
          row.delivery_lease_expires_at.getTime() - dbNowMs;
        if (leaseRemainingMs < PASSWORD_RESET_SMTP_DEADLINE_MS) {
          return {
            status: 'busy',
            retryAfterMs: Math.max(1000, leaseRemainingMs),
          };
        }

        const tokenRemainingMs = row.token_expires_at.getTime() - dbNowMs;

        if (
          row.token_used_at !== null ||
          tokenRemainingMs <= 0 ||
          !row.user_email ||
          row.user_deleted_at !== null ||
          row.user_status !== 'ACTIVE' ||
          row.tenant_status !== 'ACTIVE' ||
          row.tenant_deleted_at !== null ||
          this.crypto.emailDigest(row.user_email) !== command.selectorDigest
        ) {
          return { status: 'suppressed' };
        }

        return {
          status: 'ready',
          recipient: {
            userId,
            tenantId,
            email: row.user_email,
          },
          leaseRemainingMs,
          tokenRemainingMs,
        };
      });
    } catch (err) {
      throw wrapPrismaError(err);
    }
  }

  override async claim(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
  ): Promise<ResetClaimResult> {
    try {
      return await this.db.withTenant(owner.tenantId, async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT d.id
          FROM password_reset_deliveries d
          WHERE d.id = ${deliveryId}::uuid
            AND d.tenant_id = ${owner.tenantId}::uuid
          FOR UPDATE
        `;

        if (locked.length !== 1) {
          return { status: 'conflict' };
        }

        const rows = await tx.$queryRaw<
          Array<{
            delivery_id: string;
            delivery_status: string;
            delivery_lease_id: string | null;
            delivery_lease_expires_at: Date | null;
            db_now: Date;
            token_expires_at: Date;
            token_used_at: Date | null;
            token_user_id: string;
          }>
        >`
          SELECT
            d.id AS delivery_id,
            d.status AS delivery_status,
            d.lease_id AS delivery_lease_id,
            d.lease_expires_at AS delivery_lease_expires_at,
            clock_timestamp() AS db_now,
            t.expires_at AS token_expires_at,
            t.used_at AS token_used_at,
            t.user_id AS token_user_id
          FROM password_reset_deliveries d
          JOIN user_tokens t ON t.id = d.id AND t.tenant_id = d.tenant_id AND t.type = 'PASSWORD_RESET'
          WHERE d.id = ${deliveryId}::uuid
            AND d.tenant_id = ${owner.tenantId}::uuid
        `;

        if (rows.length !== 1) {
          return { status: 'conflict' };
        }

        const row = rows[0];
        if (!row || row.token_user_id !== owner.userId) {
          return { status: 'conflict' };
        }

        if (
          row.delivery_status === 'SENT' ||
          row.delivery_status === 'SUPPRESSED' ||
          row.delivery_status === 'FAILED'
        ) {
          return {
            status: 'terminal',
            deliveryStatus: row.delivery_status as
              | 'SENT'
              | 'SUPPRESSED'
              | 'FAILED',
          };
        }

        const dbNow = row.db_now;
        const dbNowMs = dbNow.getTime();
        const tokenExpiresAtMs = row.token_expires_at.getTime();
        const isTokenExpired =
          dbNowMs >= tokenExpiresAtMs || row.token_used_at !== null;

        const isLiveLease =
          row.delivery_status === 'SENDING' &&
          row.delivery_lease_expires_at !== null &&
          row.delivery_lease_expires_at.getTime() > dbNowMs;

        if (isTokenExpired) {
          if (isLiveLease && row.delivery_lease_expires_at) {
            const retryAfterMs = Math.max(
              0,
              row.delivery_lease_expires_at.getTime() - dbNowMs,
            );
            if (
              row.delivery_lease_expires_at.getTime() >
                tokenExpiresAtMs + 120_000 + 5_000 ||
              retryAfterMs > 125_000
            ) {
              return { status: 'conflict' };
            }
            return { status: 'busy', retryAfterMs };
          }

          const updated = await tx.$executeRaw`
            UPDATE password_reset_deliveries
            SET status = 'SUPPRESSED',
                last_error = ${PASSWORD_RESET_DELIVERY_SUPPRESSED},
                lease_id = NULL,
                lease_expires_at = NULL,
                updated_at = ${dbNow}
            WHERE id = ${deliveryId}::uuid
              AND tenant_id = ${owner.tenantId}::uuid
              AND (status = 'PENDING' OR (status = 'SENDING' AND (lease_expires_at IS NULL OR lease_expires_at <= ${dbNow})))
          `;
          if (updated === 1) {
            return { status: 'terminal', deliveryStatus: 'SUPPRESSED' };
          }
          return { status: 'conflict' };
        }

        if (isLiveLease && row.delivery_lease_expires_at) {
          const retryAfterMs = Math.max(
            0,
            row.delivery_lease_expires_at.getTime() - dbNowMs,
          );
          if (retryAfterMs > 125_000) {
            return { status: 'conflict' };
          }
          return { status: 'busy', retryAfterMs };
        }

        const leaseExpiresAt = new Date(
          dbNowMs + PASSWORD_RESET_LEASE_SECONDS * 1000,
        );

        const count = await tx.$executeRaw`
          UPDATE password_reset_deliveries
          SET status = 'SENDING',
              lease_id = ${leaseId}::uuid,
              lease_expires_at = ${leaseExpiresAt},
              updated_at = ${dbNow}
          WHERE id = ${deliveryId}::uuid
            AND tenant_id = ${owner.tenantId}::uuid
            AND (status = 'PENDING' OR (status = 'SENDING' AND (lease_expires_at IS NULL OR lease_expires_at <= ${dbNow})))
        `;

        if (count === 1) {
          return { status: 'claimed', leaseId };
        }

        return { status: 'conflict' };
      });
    } catch (err) {
      throw wrapPrismaError(err);
    }
  }

  private async executeDeliveryCas(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
    updateFn: (tx: Prisma.TransactionClient, dbNow: Date) => Promise<number>,
  ): Promise<boolean> {
    try {
      return await this.db.withTenant(owner.tenantId, async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT d.id
          FROM password_reset_deliveries d
          WHERE d.id = ${deliveryId}::uuid
            AND d.tenant_id = ${owner.tenantId}::uuid
          FOR UPDATE
        `;

        if (locked.length !== 1) {
          return false;
        }

        const [clockRow] = await tx.$queryRaw<Array<{ db_now: Date }>>`
          SELECT clock_timestamp() AS db_now
        `;
        const dbNow = clockRow?.db_now ?? new Date();

        const count = await updateFn(tx, dbNow);
        return count === 1;
      });
    } catch (err) {
      throw wrapPrismaError(err);
    }
  }

  override async markSent(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
  ): Promise<boolean> {
    return this.executeDeliveryCas(
      owner,
      deliveryId,
      leaseId,
      async (tx, dbNow) => {
        return tx.$executeRaw`
          UPDATE password_reset_deliveries
          SET status = 'SENT',
              sent_at = ${dbNow},
              lease_id = NULL,
              lease_expires_at = NULL,
              updated_at = ${dbNow}
          WHERE id = ${deliveryId}::uuid
            AND tenant_id = ${owner.tenantId}::uuid
            AND status = 'SENDING'
            AND lease_id = ${leaseId}::uuid
            AND lease_expires_at > ${dbNow}
        `;
      },
    );
  }

  override async markSuppressed(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
    code: string,
  ): Promise<boolean> {
    return this.executeDeliveryCas(
      owner,
      deliveryId,
      leaseId,
      async (tx, dbNow) => {
        return tx.$executeRaw`
          UPDATE password_reset_deliveries
          SET status = 'SUPPRESSED',
              last_error = ${code},
              lease_id = NULL,
              lease_expires_at = NULL,
              updated_at = ${dbNow}
          WHERE id = ${deliveryId}::uuid
            AND tenant_id = ${owner.tenantId}::uuid
            AND status = 'SENDING'
            AND lease_id = ${leaseId}::uuid
            AND lease_expires_at > ${dbNow}
        `;
      },
    );
  }

  override async recordFailure(
    owner: ResetOwner,
    deliveryId: string,
    leaseId: string,
    code: string,
    isFinal: boolean,
  ): Promise<boolean> {
    return this.executeDeliveryCas(
      owner,
      deliveryId,
      leaseId,
      async (tx, dbNow) => {
        return tx.$executeRaw`
          UPDATE password_reset_deliveries
          SET status = ${isFinal ? 'FAILED' : 'PENDING'}::"PasswordResetDeliveryStatus",
              failures = failures + 1,
              last_error = ${code},
              lease_id = NULL,
              lease_expires_at = NULL,
              updated_at = ${dbNow}
          WHERE id = ${deliveryId}::uuid
            AND tenant_id = ${owner.tenantId}::uuid
            AND status = 'SENDING'
            AND lease_id = ${leaseId}::uuid
            AND lease_expires_at > ${dbNow}
        `;
      },
    );
  }

  override async getDeliveryState(
    owner: ResetOwner,
    deliveryId: string,
  ): Promise<{ status: string; leaseId: string | null } | null> {
    try {
      return await this.db.withTenant(owner.tenantId, async (tx) => {
        const delivery = await tx.passwordResetDelivery.findFirst({
          where: {
            id: deliveryId,
            tenantId: owner.tenantId,
          },
          select: {
            status: true,
            leaseId: true,
          },
        });
        return delivery;
      });
    } catch (err) {
      throw wrapPrismaError(err);
    }
  }
}
