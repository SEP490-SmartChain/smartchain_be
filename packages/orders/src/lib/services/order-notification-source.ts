import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import {
  sellerNotificationKey,
  type SellerNotificationCandidate,
  type SellerNotificationIdentity,
  type SellerNotificationSource,
  type SellerNotificationTopic,
} from '@orca/shared';

type CandidateRow = {
  topic: SellerNotificationTopic;
  resourceId: string;
  sourceVersion: string;
  occurredAt: Date;
  notBefore: Date;
  expiresAt: Date | null;
};

@Injectable()
export class OrderNotificationSource implements SellerNotificationSource {
  readonly family = 'ORDERS' as const;
  constructor(private readonly db: PrismaService) {}
  discover(
    actor: SellerNotificationIdentity,
    now: Date,
  ): Promise<SellerNotificationCandidate[]> {
    return this.candidates(actor, now);
  }
  async current(
    candidate: SellerNotificationCandidate,
    actor: SellerNotificationIdentity,
    now: Date,
  ): Promise<boolean> {
    const rows = await this.candidates(
      actor,
      now,
      sellerNotificationKey(candidate),
    );
    return rows.some(
      (row) => sellerNotificationKey(row) === sellerNotificationKey(candidate),
    );
  }
  private async candidates(
    actor: SellerNotificationIdentity,
    now: Date,
    key?: string,
  ): Promise<SellerNotificationCandidate[]> {
    return this.db.withOrcaActor(
      { ...actor, action: 'orders.read' },
      async (tx) => {
        const rows = await tx.$queryRaw<CandidateRow[]>(Prisma.sql`
        WITH episodes AS (
          SELECT o.id,o.status,CASE WHEN o.status='BACKORDER' THEN extract(epoch from o.backorder_since)::text ELSE h.id::text END AS episode,
            CASE WHEN o.status='BACKORDER' THEN o.backorder_since ELSE h.changed_at END AS entered
          FROM orders o LEFT JOIN LATERAL (
            SELECT id,changed_at FROM order_status_history WHERE tenant_id=o.tenant_id AND order_id=o.id AND to_status=o.status AND from_status IS DISTINCT FROM to_status
            ORDER BY changed_at DESC,id DESC LIMIT 1
          ) h ON true
          WHERE o.tenant_id=${actor.tenantId}::uuid AND o.kind='SALES' AND o.status IN ('ON_HOLD','BACKORDER')
        ), candidates AS (
          SELECT CASE status WHEN 'ON_HOLD' THEN 'order.on_hold' ELSE 'order.backorder' END AS topic,
            id AS "resourceId",episode AS "sourceVersion",entered AS "occurredAt",entered AS "notBefore",entered+interval '24 hours' AS "expiresAt" FROM episodes WHERE entered IS NOT NULL
          UNION ALL
          SELECT CASE status WHEN 'ON_HOLD' THEN 'order.hold_reminder' ELSE 'order.backorder_followup' END,
            id,episode,entered,entered+interval '24 hours',NULL::timestamptz FROM episodes WHERE entered IS NOT NULL AND entered+interval '24 hours'<=${now}
        ) SELECT c.* FROM candidates c WHERE c."notBefore"<=${now} AND (c."expiresAt" IS NULL OR c."expiresAt">${now})
          AND ${key ? Prisma.sql`c.topic||':'||c."resourceId"::text||':'||c."sourceVersion"=${key}` : Prisma.sql`NOT EXISTS(SELECT 1 FROM seller_notifications n WHERE n.tenant_id=${actor.tenantId}::uuid AND n.dedup_key=c.topic||':'||c."resourceId"::text||':'||c."sourceVersion")`}
        ORDER BY c."notBefore",c."resourceId",c.topic LIMIT 100`);
        return rows.map((row) => ({
          ...row,
          occurredAt: row.occurredAt.toISOString(),
          notBefore: row.notBefore.toISOString(),
          expiresAt: row.expiresAt?.toISOString() ?? null,
        }));
      },
    );
  }
}
