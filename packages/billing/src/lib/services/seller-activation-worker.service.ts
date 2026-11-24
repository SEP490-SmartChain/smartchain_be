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

export type ActivationOutcome =
  | 'IDLE'
  | 'ACTIVATED'
  | 'ALREADY_ACTIVE'
  | 'WAITING';

const OUTCOMES: readonly string[] = [
  'IDLE',
  'ACTIVATED',
  'ALREADY_ACTIVE',
  'WAITING',
];

/**
 * Activates sellers after a SePay receipt is posted (SS-1277). The decision and the
 * PENDING_ACTIVATION -> ACTIVE transition live in one SQL function so the worker role never
 * gains general write access to tenants; this service only drives it.
 */
@Injectable()
export class SellerActivationWorkerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(SellerActivationWorkerService.name);
  private timer: NodeJS.Timeout | null = null;
  private unsubscribeWakeup: (() => void) | null = null;
  private isProcessing = false;

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env['NODE_ENV'] === 'test' || process.env['JEST_WORKER_ID'])
      return;
    this.unsubscribeWakeup =
      this.realtime?.subscribeWakeup('commercial_activation', () => {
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
      while ((await this.processOne()) !== 'IDLE');
    } catch (error) {
      this.logger.error({
        event: 'seller_activation_failed',
        code:
          error instanceof ApplicationError
            ? error.code
            : 'COMMERCIAL.WORKER_FAILED',
      });
    } finally {
      this.isProcessing = false;
    }
  }

  async processOne(): Promise<ActivationOutcome> {
    const rows = await this.prisma.withSystemJobContext(
      'commercial_activation',
      'outbox.update',
      (tx) =>
        tx.$queryRaw<
          { result: { status?: unknown; tenantId?: unknown } }[]
        >`SELECT orca_commercial_activate_next() AS result`,
      { jobId: 'seller-activation' },
    );
    const result = rows[0]?.result;
    const status = result?.status;
    if (typeof status !== 'string' || !OUTCOMES.includes(status))
      throw new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'COMMERCIAL.ACTIVATION_RESULT_INVALID',
        message: 'The seller activation job returned an unknown result.',
      });
    if (status === 'ACTIVATED' && typeof result?.tenantId === 'string') {
      const tenantId = result.tenantId;
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `service-activated:${tenantId}`,
          topic: 'commercial.service_activated',
          tenantId,
          payload: {
            tenantId,
            serviceStatus: 'ACTIVE',
          },
        })
        .catch(() => undefined);
      void this.realtime
        ?.publishWakeup('outbox_realtime')
        .catch(() => undefined);
    }
    return status as ActivationOutcome;
  }
}
