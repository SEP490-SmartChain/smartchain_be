import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { type SellerNotification } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import {
  ApplicationError,
  isSellerNotificationCandidate,
  SELLER_NOTIFICATION_REQUESTED,
  sellerNotificationKey,
  type SellerNotificationCandidate,
  type SellerNotificationIdentity,
  type SellerNotificationSource,
} from '@orca/shared';

type Family = SellerNotificationSource['family'];
function failure(
  code:
    | 'FORBIDDEN'
    | 'NOT_FOUND'
    | 'CLAIM_CONFLICT'
    | 'INVALID_SOURCE'
    | 'PORTAL_UNAVAILABLE'
    | 'SOURCE_CONFLICT',
) {
  return new ApplicationError({
    category:
      code === 'FORBIDDEN'
        ? 'AUTHORIZATION'
        : code === 'NOT_FOUND'
          ? 'NOT_FOUND'
          : ['CLAIM_CONFLICT', 'SOURCE_CONFLICT'].includes(code)
            ? 'CONFLICT'
            : 'BUSINESS_RULE',
    code: `SELLER_NOTIFICATION.${code}`,
    message:
      'Reload the authorized seller notification or check its delivery configuration.',
    messageKey:
      code === 'FORBIDDEN'
        ? 'common.forbidden'
        : code === 'NOT_FOUND'
          ? 'common.notFound'
          : 'common.conflict',
  });
}

/** Delivery-only state machine; source ports own all business eligibility decisions. */
export class SellerNotificationService {
  constructor(
    private readonly db: PrismaService,
    private readonly sources: readonly SellerNotificationSource[],
    private readonly portalOrigin: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async owner(
    context: OrcaDatabaseContext,
  ): Promise<SellerNotificationIdentity> {
    if (
      context.actorScope !== 'TENANT' ||
      !context.action.startsWith('seller_notification.')
    )
      throw failure('FORBIDDEN');
    const allowed = await this.db.withOrcaActor(
      context,
      (tx) =>
        tx.$queryRaw<
          Array<{ allowed: boolean }>
        >`SELECT public.orca_seller_notification_owner(${context.tenantId}::uuid) AS allowed`,
    );
    if (allowed[0]?.allowed !== true) throw failure('FORBIDDEN');
    return {
      actorScope: 'TENANT',
      sellerUserId: context.sellerUserId,
      tenantId: context.tenantId,
    };
  }
  private payload(row: SellerNotification): SellerNotificationCandidate {
    if (!isSellerNotificationCandidate(row.payload))
      throw failure('INVALID_SOURCE');
    return row.payload;
  }
  private view(row: SellerNotification) {
    const payload = this.payload(row);
    let origin: URL;
    try {
      origin = new URL(this.portalOrigin);
    } catch {
      throw failure('PORTAL_UNAVAILABLE');
    }
    if (
      origin.username ||
      origin.password ||
      origin.pathname !== '/' ||
      origin.search ||
      origin.hash ||
      (origin.protocol !== 'https:' &&
        !(
          origin.protocol === 'http:' &&
          ['localhost', '127.0.0.1'].includes(origin.hostname)
        ))
    )
      throw failure('PORTAL_UNAVAILABLE');
    const kind = payload.topic.startsWith('invoice.')
      ? 'invoice'
      : payload.topic.startsWith('payout.')
        ? 'statement'
        : 'order';
    const path =
      kind === 'invoice'
        ? `/billing?invoiceId=${payload.resourceId}`
        : kind === 'statement'
          ? `/statements?statementId=${payload.resourceId}`
          : `/orders?orderId=${payload.resourceId}`;
    return {
      id: row.id,
      family: row.family,
      status: row.status,
      payload,
      createdAt: row.createdAt.toISOString(),
      link: new URL(path, origin).toString(),
      pdfPath:
        kind === 'order'
          ? null
          : `/api/v1/billing/${kind === 'invoice' ? 'invoices' : 'statements'}/${payload.resourceId}/pdf`,
    };
  }
  async refresh(context: OrcaDatabaseContext, family: Family) {
    const actor = await this.owner(context);
    const now = this.now();
    const source = this.sources.find((item) => item.family === family);
    if (!source) throw failure('INVALID_SOURCE');
    const candidates = await source.discover(actor, now);
    if (
      candidates.length > 100 ||
      candidates.some((item) => !isSellerNotificationCandidate(item))
    )
      throw failure('INVALID_SOURCE');
    return this.db.withOrcaActor(context, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'seller-notifications:' + actor.tenantId},0))`;
      let captured = 0;
      for (const payload of candidates) {
        if (
          Date.parse(payload.notBefore) > now.getTime() ||
          (payload.expiresAt && Date.parse(payload.expiresAt) <= now.getTime())
        )
          continue;
        const dedupKey = sellerNotificationKey(payload);
        const prior = await tx.sellerNotification.findUnique({
          where: { tenantId_dedupKey: { tenantId: actor.tenantId, dedupKey } },
        });
        if (prior) {
          if (!isDeepStrictEqual(prior.payload, { ...payload }))
            throw failure('SOURCE_CONFLICT');
          continue;
        }
        const id = randomUUID();
        await tx.sellerNotification.create({
          data: {
            id,
            tenantId: actor.tenantId,
            family,
            dedupKey,
            createdAt: now,
            updatedAt: now,
            payload: { ...payload },
          },
        });
        await tx.outboxEvent.createMany({
          data: [
            {
              id,
              tenantId: actor.tenantId,
              ownerScope: 'TENANT',
              warehouseId: null,
              aggregateType: 'seller_notification',
              aggregateId: id,
              type: SELLER_NOTIFICATION_REQUESTED,
              schemaVersion: 1,
              createdAt: now,
              payload: {
                eventId: id,
                eventType: SELLER_NOTIFICATION_REQUESTED,
                schemaVersion: 1,
                occurredAt: now.toISOString(),
                recordedAt: now.toISOString(),
                ownerScope: 'TENANT',
                tenantId: actor.tenantId,
                warehouseId: null,
                payload: { ...payload },
              },
            },
          ],
        });
        captured++;
      }
      return { captured, hasMore: candidates.length === 100 };
    });
  }
  async pending(context: OrcaDatabaseContext, family: Family) {
    const actor = await this.owner(context);
    const rows = await this.db.withOrcaActor(context, (tx) =>
      tx.sellerNotification.findMany({
        where: { tenantId: actor.tenantId, family, status: 'PENDING' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 100,
      }),
    );
    return { items: rows.map((row) => this.view(row)) };
  }
  async get(id: string, context: OrcaDatabaseContext) {
    const actor = await this.owner(context);
    const row = await this.db.withOrcaActor(context, (tx) =>
      tx.sellerNotification.findFirst({
        where: { id, tenantId: actor.tenantId },
      }),
    );
    if (!row) throw failure('NOT_FOUND');
    return this.view(row);
  }
  async claim(id: string, claimRef: string, context: OrcaDatabaseContext) {
    const actor = await this.owner(context);
    const initial = await this.db.withOrcaActor(context, (tx) =>
      tx.sellerNotification.findFirst({
        where: { id, tenantId: actor.tenantId },
      }),
    );
    if (!initial) throw failure('NOT_FOUND');
    const payload = this.payload(initial),
      source = this.sources.find((item) => item.family === initial.family);
    const current =
      initial.status === 'PENDING' && source
        ? await source.current(payload, actor, this.now())
        : false;
    return this.db.withOrcaActor(context, async (tx) => {
      const rows = await tx.$queryRaw<
        SellerNotification[]
      >`SELECT id,tenant_id AS "tenantId",dedup_key AS "dedupKey",family,payload,status,claim_ref AS "claimRef",claimed_by_user_id AS "claimedByUserId",recipient,claimed_at AS "claimedAt",completed_at AS "completedAt",created_at AS "createdAt",updated_at AS "updatedAt" FROM seller_notifications WHERE id=${id}::uuid AND tenant_id=${actor.tenantId}::uuid FOR UPDATE`;
      const row = rows[0];
      if (!row) throw failure('NOT_FOUND');
      if (row.status === 'SUPPRESSED')
        return {
          ...this.view(row),
          shouldSend: false,
          claimRef: null,
          recipient: null,
        };
      if (row.status !== 'PENDING') {
        if (
          row.claimRef !== claimRef ||
          row.claimedByUserId !== actor.sellerUserId
        )
          throw failure('CLAIM_CONFLICT');
        // An uncertain/lost first claim response never authorizes another provider call.
        return {
          ...this.view(row),
          shouldSend: false,
          claimRef: row.claimRef,
          recipient: null,
        };
      }
      const now = this.now();
      if (
        !current ||
        Date.parse(payload.notBefore) > now.getTime() ||
        (payload.expiresAt && Date.parse(payload.expiresAt) <= now.getTime())
      ) {
        const suppressed = await tx.sellerNotification.update({
          where: { id },
          data: { status: 'SUPPRESSED', completedAt: now },
        });
        return {
          ...this.view(suppressed),
          shouldSend: false,
          claimRef: null,
          recipient: null,
        };
      }
      const recipient = await tx.user.findFirst({
        where: {
          id: actor.sellerUserId,
          tenantId: actor.tenantId,
          status: 'ACTIVE',
          deletedAt: null,
        },
        select: { email: true },
      });
      if (
        !recipient ||
        recipient.email.length > 320 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient.email)
      )
        throw failure('FORBIDDEN');
      const claimed = await tx.sellerNotification.update({
        where: { id },
        data: {
          status: 'CLAIMED',
          claimRef,
          claimedByUserId: actor.sellerUserId,
          recipient: recipient.email,
          claimedAt: now,
        },
      });
      return {
        ...this.view(claimed),
        shouldSend: true,
        claimRef,
        recipient: recipient.email,
      };
    });
  }
  async outcome(
    id: string,
    claimRef: string,
    status: 'DELIVERED' | 'FAILED' | 'UNKNOWN',
    context: OrcaDatabaseContext,
  ) {
    const actor = await this.owner(context);
    return this.db.withOrcaActor(context, async (tx) => {
      await tx.$executeRaw`SELECT id FROM seller_notifications WHERE id=${id}::uuid AND tenant_id=${actor.tenantId}::uuid FOR UPDATE`;
      const row = await tx.sellerNotification.findFirst({
        where: { id, tenantId: actor.tenantId },
      });
      if (!row) throw failure('NOT_FOUND');
      if (
        row.claimRef !== claimRef ||
        row.claimedByUserId !== actor.sellerUserId
      )
        throw failure('CLAIM_CONFLICT');
      if (row.status === status) return this.view(row);
      if (row.status !== 'CLAIMED') throw failure('CLAIM_CONFLICT');
      return this.view(
        await tx.sellerNotification.update({
          where: { id },
          data: { status, completedAt: this.now() },
        }),
      );
    });
  }
}
