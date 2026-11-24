import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';

import { PrismaService } from '@orca/db';
import { ApplicationError, RealtimeEventBusPort } from '@orca/shared';

import { OnboardingInvoiceService } from './onboarding-invoice.service';
import { SigningVerificationService } from './signing-verification.service';
import { PlanChangeWorkerService } from './plan-change-worker.service';
import { SignNowReceiptWorkerService } from './signnow-receipt-worker.service';
import { commercialError } from '../domain/commercial.errors';

interface CommercialEvent {
  readonly id: string;
  readonly tenant_id: string;
  readonly aggregate_id: string;
  readonly type: string;
  readonly attempts: number;
  readonly document_id: string | null;
}

/** A single worker claims only SS-990 intents. A signature event stays pending until evidence + invoice are committed. */
@Injectable()
export class CommercialOutboxService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(CommercialOutboxService.name);
  private timer: NodeJS.Timeout | null = null;
  private unsubscribeWakeup: (() => void) | null = null;
  private isProcessing = false;
  constructor(
    private readonly prisma: PrismaService,
    private readonly signing: SigningVerificationService,
    private readonly invoices: OnboardingInvoiceService,
    private readonly plans: PlanChangeWorkerService,
    private readonly receipts: SignNowReceiptWorkerService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env['NODE_ENV'] === 'test' || process.env['JEST_WORKER_ID'])
      return;
    this.unsubscribeWakeup =
      this.realtime?.subscribeWakeup('commercial_signnow', () => {
        void this.tick();
      }) ?? null;
    this.timer = setInterval(() => {
      void this.tick();
    }, 5000);
    this.timer.unref();
  }
  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.unsubscribeWakeup) {
      this.unsubscribeWakeup();
      this.unsubscribeWakeup = null;
    }
  }

  private async tick(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;
    try {
      await this.receipts.processOne();
      await this.processOne();
    } catch (error) {
      this.logger.error({
        event: 'commercial_outbox_failed',
        code:
          error instanceof ApplicationError
            ? error.code
            : 'COMMERCIAL.WORKER_FAILED',
      });
    } finally {
      this.isProcessing = false;
    }
  }

  async processOne(): Promise<boolean> {
    const events = await this.prisma.withSystemJobContext(
      'commercial_outbox',
      'outbox.update',
      (tx) => tx.$queryRaw<CommercialEvent[]>`
      WITH candidate AS (
        SELECT id FROM outbox_events WHERE aggregate_type='contract'
          AND type IN ('commercial.signing_requested','commercial.signing_reconcile','commercial.invoice_requested','commercial.plan_change_due')
          AND status='PENDING' AND available_at<=now() AND tenant_id IS NOT NULL
        ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED
      ) UPDATE outbox_events o SET available_at=now()+interval '2 minutes',updated_at=now()
        FROM candidate c WHERE o.id=c.id RETURNING o.id,o.tenant_id,o.aggregate_id,o.type,o.attempts,o.payload->>'documentId' AS document_id`,
    );
    const event = events[0];
    if (!event) return false;
    let isIssuingInvoice = false;
    try {
      if (event.type === 'commercial.signing_reconcile' && !event.document_id)
        throw commercialError(
          'SIGNNOW_DOCUMENT_INVALID',
          'A reconciliation event requires a provider document.',
          'VALIDATION',
        );
      const result =
        event.type === 'commercial.plan_change_due'
          ? await this.plans.applyDue(event.tenant_id, event.aggregate_id)
          : event.type === 'commercial.signing_reconcile' && event.document_id
            ? await this.signing.reconcile(
                event.tenant_id,
                event.aggregate_id,
                event.document_id,
              )
            : event.type === 'commercial.signing_requested'
              ? await this.signing.process(event.tenant_id, event.aggregate_id)
              : 'COMPLETED';
      let issuedInvoiceId: string | null = null;
      if (
        result === 'COMPLETED' &&
        event.type !== 'commercial.plan_change_due'
      ) {
        isIssuingInvoice = true;
        issuedInvoiceId = await this.invoices.issueForVerifiedContract(
          event.tenant_id,
          event.aggregate_id,
        );
        isIssuingInvoice = false;
      }
      await this.prisma.withSystemJobContext(
        'commercial_outbox',
        'outbox.update',
        async (tx) => {
          await tx.outboxEvent.update({
            where: { id: event.id },
            data:
              result === 'WAITING'
                ? {
                    availableAt: new Date(
                      Date.now() +
                        (event.type === 'commercial.signing_requested'
                          ? 120000
                          : 30000),
                    ),
                    lastError: null,
                  }
                : {
                    status:
                      result === 'COMPLETED' || result === 'CLOSED'
                        ? 'PUBLISHED'
                        : 'FAILED',
                    publishedAt:
                      result === 'COMPLETED' || result === 'CLOSED'
                        ? new Date()
                        : null,
                    lastError:
                      result === 'STOPPED'
                        ? 'COMMERCIAL.SIGNING_REQUIRES_REVIEW'
                        : null,
                  },
          });
        },
        { tenantId: event.tenant_id, jobId: event.id },
      );
      if (
        result === 'COMPLETED' &&
        (event.type === 'commercial.signing_requested' ||
          event.type === 'commercial.signing_reconcile')
      ) {
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `contract-signed:${event.aggregate_id}:${event.id}`,
            topic: 'commercial.contract_signed',
            tenantId: event.tenant_id,
            payload: {
              tenantId: event.tenant_id,
              contractId: event.aggregate_id,
              requestId: event.id,
              invoiceId: issuedInvoiceId,
            },
          })
          .catch(() => undefined);
      } else if (
        result === 'STOPPED' &&
        (event.type === 'commercial.signing_requested' ||
          event.type === 'commercial.signing_reconcile')
      ) {
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `contract-declined:${event.aggregate_id}:${event.id}`,
            topic: 'commercial.signing_declined',
            tenantId: event.tenant_id,
            payload: {
              tenantId: event.tenant_id,
              contractId: event.aggregate_id,
              requestId: event.id,
            },
          })
          .catch(() => undefined);
      } else if (
        result === 'COMPLETED' &&
        event.type === 'commercial.plan_change_due'
      ) {
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `plan-change-applied:${event.aggregate_id}:${event.id}`,
            topic: 'commercial.plan_change_applied',
            tenantId: event.tenant_id,
            payload: {
              tenantId: event.tenant_id,
              contractId: event.aggregate_id,
            },
          })
          .catch(() => undefined);
      }
      if (issuedInvoiceId) {
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `invoice-issued:${issuedInvoiceId}`,
            topic: 'invoice.issued',
            tenantId: event.tenant_id,
            payload: {
              tenantId: event.tenant_id,
              contractId: event.aggregate_id,
              invoiceId: issuedInvoiceId,
            },
          })
          .catch(() => undefined);
      }
    } catch (error) {
      const shouldRetryInvoice =
        isIssuingInvoice &&
        error instanceof ApplicationError &&
        (error.retryable ||
          error.category === 'DEPENDENCY_UNAVAILABLE' ||
          error.category === 'DEPENDENCY_TIMEOUT');
      await this.prisma.withSystemJobContext(
        'commercial_outbox',
        'outbox.update',
        async (tx) => {
          await tx.outboxEvent.update({
            where: { id: event.id },
            data: {
              attempts: { increment: 1 },
              availableAt: new Date(
                Date.now() + (shouldRetryInvoice ? 300000 : 60000),
              ),
              status:
                event.attempts >= (shouldRetryInvoice ? 9 : 4)
                  ? 'FAILED'
                  : 'PENDING',
              lastError:
                error instanceof ApplicationError
                  ? error.code
                  : 'COMMERCIAL.WORKER_FAILED',
            },
          });
        },
        { tenantId: event.tenant_id, jobId: event.id },
      );
    }
    return true;
  }
}
