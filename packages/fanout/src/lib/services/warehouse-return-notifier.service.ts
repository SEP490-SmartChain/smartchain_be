import {
  Injectable,
  Logger,
  type OnModuleInit,
  type OnModuleDestroy,
} from '@nestjs/common';
import { PrismaService } from '@orca/db';
import { SmtpEmailTransport } from '@orca/iam';
import { ApplicationError } from '@orca/shared';
import { WebhookDeliveryConfig } from '../config/webhook-delivery.config';
@Injectable()
export class WarehouseReturnNotifier implements OnModuleInit, OnModuleDestroy {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running = false;
  private readonly logger = new Logger(WarehouseReturnNotifier.name);
  constructor(
    private readonly db: PrismaService,
    private readonly mail: SmtpEmailTransport,
    private readonly config: WebhookDeliveryConfig,
  ) {}
  onModuleInit() {
    if (this.config.pollerEnabled) {
      this.timer = setInterval(() => void this.tick(), 5000);
      this.timer.unref();
    }
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.deliver();
    } catch {
      this.logger.warn({ code: 'RETURN_NOTICE.POLL_FAILED' });
    } finally {
      this.running = false;
    }
  }
  async deliver() {
    const rows = await this.db.withSystemJobContext(
      'returns_ingest',
      'returns.create',
      (tx) =>
        tx.$queryRaw<
          {
            id: string;
            returnOrderId: string;
            recipient: string;
            token: string;
          }[]
        >`SELECT * FROM public.orca_warehouse_return_notice_claim()`,
    );
    let delivered = 0;
    for (const row of rows) {
      let status = 'DELIVERED';
      try {
        const text = `ORCA: Return ${row.returnOrderId} is expected at your warehouse. Open the scoped Returns workspace to review the source and scan physical arrival. This message does not confirm receipt or post inventory.`;
        await this.mail.sendMail({
          to: row.recipient,
          subject: '[ORCA] Expected returned parcel',
          text,
          html: `<p>${text}</p>`,
          messageId: `<orca-return-${row.id}@orca.local>`,
        });
        delivered++;
      } catch (error) {
        const cause =
          error instanceof ApplicationError ? error.cause : undefined;
        const code =
          typeof cause === 'object' && cause !== null && 'responseCode' in cause
            ? Number(cause.responseCode)
            : null;
        status =
          code !== null && code >= 400 && code < 500
            ? 'PENDING'
            : code !== null && code >= 500
              ? 'FAILED'
              : 'UNKNOWN';
      }
      await this.db.withSystemJobContext(
        'returns_ingest',
        'returns.create',
        (tx) =>
          tx.$executeRaw`SELECT public.orca_warehouse_return_notice_outcome(${row.id}::uuid,${row.token}::uuid,${status})`,
      );
    }
    return { processed: rows.length, delivered };
  }
}
