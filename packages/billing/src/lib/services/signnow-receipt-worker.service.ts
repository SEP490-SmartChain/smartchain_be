import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { PrismaService } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';

import { SignNowPort } from '../ports/signnow.port';

interface ReceiptRow {
  readonly id: string;
  readonly document_id: string;
  readonly provider_environment: string;
  readonly attempts: number;
}

@Injectable()
export class SignNowReceiptWorkerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signNow: SignNowPort,
  ) {}

  async processOne(): Promise<boolean> {
    const rows = await this.prisma.withSystemJobContext(
      'commercial_signnow_receipts',
      'signnow_event.update',
      (tx) => tx.$queryRaw<ReceiptRow[]>`
      WITH candidate AS (SELECT id FROM signnow_event_receipts WHERE status='RECEIVED' AND available_at<=now() ORDER BY received_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      UPDATE signnow_event_receipts r SET available_at=now()+interval '2 minutes' FROM candidate c WHERE r.id=c.id
      RETURNING r.id,r.document_id,r.provider_environment,r.attempts`,
    );
    const row = rows[0];
    if (!row) return false;
    try {
      await this.prisma.withSystemJobContext(
        'commercial_signnow_receipts',
        'outbox.create',
        async (tx) => {
          const intent =
            row.provider_environment === this.signNow.environment()
              ? await tx.contractSigningRequest.findFirst({
                  where: {
                    documentId: row.document_id,
                    providerEnvironment: row.provider_environment,
                  },
                  select: {
                    id: true,
                    tenantId: true,
                    contractId: true,
                    status: true,
                  },
                })
              : null;
          if (intent && intent.status !== 'COMPLETED')
            await tx.outboxEvent.createMany({
              data: [
                {
                  id: randomUUID(),
                  tenantId: intent.tenantId,
                  ownerScope: 'TENANT',
                  aggregateType: 'contract',
                  aggregateId: intent.contractId,
                  type: 'commercial.signing_requested',
                  payload: {
                    version: '1.0',
                    tenantId: intent.tenantId,
                    contractId: intent.contractId,
                    requestId: intent.id,
                    receiptId: row.id,
                  },
                },
              ],
            });
          await tx.signNowEventReceipt.update({
            where: { id: row.id },
            data: {
              status: 'PROCESSED',
              processedAt: new Date(),
              lastError: null,
            },
          });
        },
        { jobId: row.id },
      );
    } catch (failure) {
      await this.prisma.withSystemJobContext(
        'commercial_signnow_receipts',
        'signnow_event.update',
        (tx) =>
          tx.signNowEventReceipt.update({
            where: { id: row.id },
            data: {
              attempts: { increment: 1 },
              availableAt: new Date(Date.now() + 60000),
              status: row.attempts >= 4 ? 'FAILED' : 'RECEIVED',
              lastError:
                failure instanceof ApplicationError
                  ? failure.code
                  : 'COMMERCIAL.WEBHOOK_DISPATCH_FAILED',
            },
          }),
        { jobId: row.id },
      );
    }
    return true;
  }
}
