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

/** Read-only finance projection. No posting, approval, payment or core-event consumption. */
@Injectable()
export class BillingNotificationSource implements SellerNotificationSource {
  readonly family = 'BILLING' as const;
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
      { ...actor, action: 'finance.read' },
      async (tx) => {
        // Anti-join prevents a recovered edge from repeatedly paging the same first 100 documents.
        const rows = await tx.$queryRaw<CandidateRow[]>(Prisma.sql`
        WITH candidates AS (
          SELECT 'invoice.issued'::text AS topic, i.id AS "resourceId", '1'::text AS "sourceVersion",
            i.issued_at AS "occurredAt", i.issued_at AS "notBefore", NULL::timestamptz AS "expiresAt"
          FROM invoices i WHERE i.tenant_id=${actor.tenantId}::uuid AND i.status='ISSUED' AND i.issued_at IS NOT NULL
          UNION ALL
          SELECT 'invoice.due_soon',i.id,'1',i.issued_at,
            (i.due_on-2)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh',
            (i.due_on-1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
          FROM invoices i WHERE i.tenant_id=${actor.tenantId}::uuid AND i.status='ISSUED' AND i.issued_at IS NOT NULL
            AND i.document_type<>'SERVICE' AND i.due_on=(${now}::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh')::date+2
            AND EXISTS(SELECT 1 FROM payment_obligations o WHERE o.tenant_id=i.tenant_id AND o.invoice_id=i.id
              AND o.status IN ('OPEN','PARTIAL') AND o.amount_due_vnd >
                coalesce((SELECT sum(a.amount_vnd) FROM payment_allocations a JOIN payment_transactions p ON p.id=a.payment_transaction_id AND p.tenant_id=a.tenant_id
                  WHERE a.tenant_id=o.tenant_id AND a.payment_obligation_id=o.id AND p.status='VERIFIED'),0)
                +coalesce((SELECT sum(x.amount_vnd) FROM ledger_obligation_offsets x WHERE x.tenant_id=o.tenant_id AND x.payment_obligation_id=o.id),0))
          UNION ALL
          SELECT 'payout.sent',s.id,s.revision::text,s.sent_at,s.sent_at,s.review_deadline_at-interval '18 hours'
          FROM payout_statements s WHERE s.tenant_id=${actor.tenantId}::uuid AND s.status='SENT' AND s.cutoff_at IS NOT NULL AND s.sent_at IS NOT NULL AND s.sent_at<s.review_deadline_at-interval '18 hours' AND s.review_deadline_at-interval '18 hours'>${now}
          UNION ALL
          SELECT 'payout.review_reminder',s.id,s.revision::text,s.sent_at,s.review_deadline_at-interval '18 hours',s.review_deadline_at
          FROM payout_statements s WHERE s.tenant_id=${actor.tenantId}::uuid AND s.status='SENT' AND s.cutoff_at IS NOT NULL AND s.sent_at IS NOT NULL
            AND ${now}>=s.review_deadline_at-interval '18 hours' AND ${now}<s.review_deadline_at
          UNION ALL
          SELECT 'payout.approved',s.id,s.revision::text,s.approved_at,s.approved_at,NULL::timestamptz
          FROM payout_statements s WHERE s.tenant_id=${actor.tenantId}::uuid AND s.status IN ('APPROVED','PAID') AND s.cutoff_at IS NOT NULL AND s.approved_at IS NOT NULL
        ) SELECT c.* FROM candidates c WHERE c."notBefore"<=${now}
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
