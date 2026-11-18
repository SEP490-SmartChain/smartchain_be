import { Injectable } from '@nestjs/common';
import type { Prisma, ReceiptNotification } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import {
  ApplicationError,
  isAsnReceivedPayloadV1,
  type AsnReceivedPayloadV1,
} from '@orca/shared';
import { InventoryClock } from '../adapters/inventory-clock';
import type {
  ReceiptNotificationClaimDto,
  ReceiptNotificationOutcomeDto,
} from '../dto/receipt-notification.dto';

type NotificationContext = OrcaRlsContext & {
  readonly notificationApiKeyId?: string;
};

export interface ReceiptNotificationView {
  readonly id: string;
  readonly status: string;
  readonly payload: AsnReceivedPayloadV1;
  readonly createdAt: Date;
}
export interface ReceiptNotificationClaim extends ReceiptNotificationView {
  readonly shouldSend: boolean;
  readonly claimRef: string | null;
  readonly recipient: string | null;
}
function failure(
  reason: 'FORBIDDEN' | 'NOT_FOUND' | 'CLAIM_CONFLICT' | 'INVALID_EVIDENCE',
): ApplicationError {
  return new ApplicationError({
    category:
      reason === 'FORBIDDEN'
        ? 'AUTHORIZATION'
        : reason === 'NOT_FOUND'
          ? 'NOT_FOUND'
          : 'CONFLICT',
    code: `RECEIPT_NOTIFICATION.${reason}`,
    message:
      reason === 'NOT_FOUND'
        ? 'The notification is unavailable in this seller scope.'
        : 'This delivery cannot proceed with the current claim or evidence.',
    messageKey: reason === 'FORBIDDEN' ? 'common.forbidden' : 'common.conflict',
  });
}
@Injectable()
export class ReceiptNotificationService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: InventoryClock,
  ) {}

  async pending(
    context: NotificationContext,
  ): Promise<{ items: ReceiptNotificationView[] }> {
    const tenantId = this.owner(context, 'asn_notification.read');
    return this.withContext(context, async (tx) => ({
      items: (
        await tx.receiptNotification.findMany({
          where: { tenantId, status: 'PENDING' },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 100,
        })
      ).map((row) => this.view(row)),
    }));
  }
  async get(
    id: string,
    context: NotificationContext,
  ): Promise<ReceiptNotificationView> {
    const tenantId = this.owner(context, 'asn_notification.read');
    return this.withContext(context, async (tx) => {
      const row = await tx.receiptNotification.findFirst({
        where: { id, tenantId },
      });
      if (!row) throw failure('NOT_FOUND');
      return this.view(row);
    });
  }
  async claim(
    id: string,
    input: ReceiptNotificationClaimDto,
    context: NotificationContext,
  ): Promise<ReceiptNotificationClaim> {
    const tenantId = this.owner(context, 'asn_notification.update');
    if (context.actorScope !== 'TENANT') throw failure('FORBIDDEN');
    return this.withContext(context, async (tx) => {
      await tx.$queryRaw`SELECT id FROM receipt_notifications WHERE id=${id}::uuid AND tenant_id=${tenantId}::uuid FOR UPDATE`;
      const row = await tx.receiptNotification.findFirst({
        where: { id, tenantId },
      });
      if (!row) throw failure('NOT_FOUND');
      if (row.status !== 'PENDING') {
        if (
          row.claimRef !== input.claimRef ||
          row.claimedByUserId !== context.sellerUserId ||
          row.claimedByApiKeyId !== (context.notificationApiKeyId ?? null)
        )
          throw failure('CLAIM_CONFLICT');
        // A lost claim response may have preceded an external send. Replays must not send again.
        return {
          ...this.view(row),
          shouldSend: false,
          claimRef: row.claimRef,
          recipient: row.recipient,
        };
      }
      const owner = await tx.user.findFirst({
        where: {
          id: context.sellerUserId,
          tenantId,
          status: 'ACTIVE',
          deletedAt: null,
        },
        select: { email: true },
      });
      if (
        !owner ||
        owner.email.length > 320 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(owner.email)
      )
        throw failure('FORBIDDEN');
      const claimed = await tx.receiptNotification.update({
        where: { id },
        data: {
          status: 'CLAIMED',
          claimRef: input.claimRef,
          claimedByUserId: context.sellerUserId,
          claimedByApiKeyId: context.notificationApiKeyId ?? null,
          recipient: owner.email,
          claimedAt: this.clock.now(),
        },
      });
      return {
        ...this.view(claimed),
        shouldSend: true,
        claimRef: claimed.claimRef,
        recipient: claimed.recipient,
      };
    });
  }
  async outcome(
    id: string,
    input: ReceiptNotificationOutcomeDto,
    context: NotificationContext,
  ): Promise<ReceiptNotificationView> {
    const tenantId = this.owner(context, 'asn_notification.update');
    if (context.actorScope !== 'TENANT') throw failure('FORBIDDEN');
    return this.withContext(context, async (tx) => {
      await tx.$queryRaw`SELECT id FROM receipt_notifications WHERE id=${id}::uuid AND tenant_id=${tenantId}::uuid FOR UPDATE`;
      const row = await tx.receiptNotification.findFirst({
        where: { id, tenantId },
      });
      if (!row) throw failure('NOT_FOUND');
      if (
        row.claimRef !== input.claimRef ||
        row.claimedByUserId !== context.sellerUserId ||
        row.claimedByApiKeyId !== (context.notificationApiKeyId ?? null)
      )
        throw failure('CLAIM_CONFLICT');
      if (row.status === input.status && row.completedAt) return this.view(row);
      if (row.status !== 'CLAIMED') throw failure('CLAIM_CONFLICT');
      return this.view(
        await tx.receiptNotification.update({
          where: { id },
          data: { status: input.status, completedAt: this.clock.now() },
        }),
      );
    });
  }
  private withContext<T>(
    context: NotificationContext,
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.db.withOrcaContext(context, async (tx) => {
      // Always clear the optional setting for interactive Owner requests too.
      const apiKeyId = context.notificationApiKeyId ?? '';
      await tx.$executeRaw`SELECT set_config('app.notification_api_key', ${apiKeyId}, true)`;
      return operation(tx);
    });
  }
  private owner(context: OrcaRlsContext, action: string): string {
    if (context.actorScope !== 'TENANT' || context.action !== action)
      throw failure('FORBIDDEN');
    return context.tenantId;
  }
  private view(row: ReceiptNotification): ReceiptNotificationView {
    if (!isAsnReceivedPayloadV1(row.payload)) throw failure('INVALID_EVIDENCE');
    return {
      id: row.id,
      status: row.status,
      payload: row.payload,
      createdAt: row.createdAt,
    };
  }
}
