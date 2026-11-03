import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  Prisma,
  type LedgerAccountKind,
  type LedgerEntryType,
} from '@prisma/client';

import { PrismaService } from '@orca/db';
import { LedgerCreditPort, type LedgerCreditSource } from '@orca/shared';

import { commercialError } from '../domain/commercial.errors';
import { BillingClock } from './billing-clock';

interface CreditEvidence {
  account_kind: LedgerAccountKind;
  entry_type: LedgerEntryType;
  amount_vnd: Prisma.Decimal;
  source_type: string;
  component_key: string;
  effective_at: Date;
  evidence_ref: string;
}

@Injectable()
export class LedgerFacade extends LedgerCreditPort {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: BillingClock,
  ) {
    super();
  }

  override async credit(
    source: LedgerCreditSource,
  ): Promise<{ entryIds: readonly string[]; isReplay: boolean }> {
    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (
      !uuid.test(source.tenantId) ||
      !uuid.test(source.sourceId) ||
      ![
        'RECONCILIATION_POSTING',
        'APPROVED_CLAIM',
        'PAYMENT_TRANSACTION',
      ].includes(source.sourceType)
    )
      throw commercialError(
        'LEDGER_SOURCE_INVALID',
        'A typed verified financial source is required.',
        'VALIDATION',
      );
    return this.db.withSystemJobContext(
      'ledger_credit',
      'finance.create',
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'seller-finance:' + source.tenantId},0))`;
        const evidence = await tx.$queryRaw<
          CreditEvidence[]
        >`SELECT * FROM orca_ledger_credit_source(${source.tenantId}::uuid,${source.sourceType},${source.sourceId}::uuid)`;
        if (!evidence.length)
          throw commercialError(
            'LEDGER_SOURCE_UNVERIFIED',
            'The source is missing, unverified or outside this seller.',
            'BUSINESS_RULE',
          );
        const entryIds: string[] = [];
        let isReplay = true;
        for (const row of evidence) {
          const key = {
            tenantId: source.tenantId,
            accountKind: row.account_kind,
            sourceType: row.source_type,
            sourceId: source.sourceId,
            componentKey: row.component_key,
          };
          const prior = await tx.sellerLedgerEntry.findUnique({
            where: {
              tenantId_accountKind_sourceType_sourceId_componentKey: key,
            },
          });
          if (prior) {
            if (
              prior.entryType !== row.entry_type ||
              !prior.signedAmountVnd.eq(row.amount_vnd) ||
              prior.evidenceRef !== row.evidence_ref
            )
              throw commercialError(
                'LEDGER_SOURCE_CONFLICT',
                'This financial reference already has different evidence.',
              );
            entryIds.push(prior.id);
            continue;
          }
          const entry = await tx.sellerLedgerEntry.create({
            data: {
              ...key,
              id: randomUUID(),
              entryType: row.entry_type,
              signedAmountVnd: row.amount_vnd,
              effectiveAt: row.effective_at,
              postedAt: this.clock.now(),
              evidenceRef: row.evidence_ref,
            },
          });
          entryIds.push(entry.id);
          isReplay = false;
          await tx.outboxEvent.createMany({
            data: [
              {
                id: randomUUID(),
                ownerScope: 'TENANT',
                tenantId: source.tenantId,
                aggregateType: 'seller_ledger',
                aggregateId: entry.id,
                type: 'ledger.credit_posted',
                schemaVersion: 1,
                payload: {
                  version: '1.0',
                  tenantId: source.tenantId,
                  entryId: entry.id,
                  sourceType: source.sourceType,
                  sourceId: source.sourceId,
                  amountVnd: row.amount_vnd.toFixed(0),
                  accountKind: row.account_kind,
                },
              },
            ],
          });
        }
        return { entryIds, isReplay };
      },
      { tenantId: source.tenantId, jobId: source.sourceId },
    );
  }
}
