import { Injectable } from '@nestjs/common';

import { PrismaService } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';

import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import { passwordResetUnavailable } from '../domain/password-reset.errors';
import type {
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

        if (users.length !== 1 || !users[0]) {
          return null;
        }
        return { userId: users[0].id, tenantId: users[0].tenantId };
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
      return await this.db.withTenant(owner.tenantId, async (tx) => {
        const user = await tx.user.findFirst({
          where: {
            id: owner.userId,
            tenantId: owner.tenantId,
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
            tenantId: owner.tenantId,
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
}
