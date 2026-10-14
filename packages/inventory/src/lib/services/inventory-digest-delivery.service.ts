import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@smartchain/db';
import { inventoryError } from '../domain/inventory-operation.errors';
import type {
  InventoryDigestClaimDto,
  InventoryDigestOutcomeDto,
} from '../dto/inventory-digest-delivery.dto';

@Injectable()
export class InventoryDigestDeliveryService {
  constructor(private readonly db: PrismaService) {}

  async pending(context: OrcaRlsContext) {
    const tenantId = this.owner(context, 'stock_notification.read');
    const rows = await this.db.withOrcaContext(context, (tx) =>
      tx.inventoryNotificationDigest.findMany({
        where: { tenantId, status: 'PENDING' },
        orderBy: [{ businessDate: 'asc' }, { channel: 'asc' }],
        take: 100,
      }),
    );
    return { items: rows.map((row) => this.view(row)) };
  }

  claim(id: string, input: InventoryDigestClaimDto, context: OrcaRlsContext) {
    const tenantId = this.owner(context, 'stock_notification.update');
    return this.db.withOrcaContext(context, async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM inventory_notification_digests
        WHERE id=${id}::uuid AND tenant_id=${tenantId}::uuid FOR UPDATE`);
      const row = await tx.inventoryNotificationDigest.findFirst({
        where: { id, tenantId },
      });
      if (!row)
        throw inventoryError(
          'NOT_FOUND',
          'Digest is unavailable in this seller scope.',
        );
      if (row.status === 'CLAIMED' && row.claimRef === input.claimRef)
        return this.view(row);
      if (row.status !== 'PENDING')
        throw inventoryError(
          'DIGEST_ALREADY_CLAIMED',
          'Digest is no longer pending delivery.',
        );
      return this.view(
        await tx.inventoryNotificationDigest.update({
          where: { id: row.id },
          data: {
            status: 'CLAIMED',
            claimRef: input.claimRef,
            claimedAt: new Date(),
            attempts: { increment: 1 },
          },
        }),
      );
    });
  }

  outcome(
    id: string,
    input: InventoryDigestOutcomeDto,
    context: OrcaRlsContext,
  ) {
    const tenantId = this.owner(context, 'stock_notification.update');
    return this.db.withOrcaContext(context, async (tx) => {
      await tx.$queryRaw(Prisma.sql`
        SELECT id FROM inventory_notification_digests
        WHERE id=${id}::uuid AND tenant_id=${tenantId}::uuid FOR UPDATE`);
      const row = await tx.inventoryNotificationDigest.findFirst({
        where: { id, tenantId },
      });
      if (!row)
        throw inventoryError(
          'NOT_FOUND',
          'Digest is unavailable in this seller scope.',
        );
      if (
        row.claimRef === input.claimRef &&
        row.status === input.status &&
        row.completedAt
      )
        return this.view(row);
      if (row.status !== 'CLAIMED' || row.claimRef !== input.claimRef)
        throw inventoryError(
          'DIGEST_CLAIM_MISMATCH',
          'Delivery result does not match the active claim.',
        );
      return this.view(
        await tx.inventoryNotificationDigest.update({
          where: { id: row.id },
          data: {
            status: input.status,
            completedAt: new Date(),
            lastError:
              input.status === 'DELIVERED'
                ? null
                : (input.lastError ?? 'Delivery result is uncertain.'),
          },
        }),
      );
    });
  }

  private owner(context: OrcaRlsContext, action: string): string {
    if (
      context.actorScope !== 'TENANT' ||
      context.action !== action ||
      !context.tenantId
    )
      throw inventoryError(
        'FORBIDDEN',
        'Seller-owner digest scope is required.',
      );
    return context.tenantId;
  }

  private view<T extends { businessDate: Date }>(row: T) {
    return {
      ...row,
      businessDate: row.businessDate.toISOString().slice(0, 10),
    };
  }
}
