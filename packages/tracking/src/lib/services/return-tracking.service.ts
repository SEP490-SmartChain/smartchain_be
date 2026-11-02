import { Injectable } from '@nestjs/common';
import { PrismaService } from '@orca/db';
import { DispatchRepository, DispatchService } from '@orca/dispatch';
@Injectable()
export class ReturnTrackingService {
  constructor(
    private readonly db: PrismaService,
    private readonly dispatch: DispatchRepository,
    private readonly service: DispatchService,
  ) {}
  async pollReturns(): Promise<{ processed: number; failed: number }> {
    const rows = await this.db.withSystemJobContext(
      'dispatch_booking',
      'shipment.read',
      (tx) =>
        tx.$queryRaw<
          { id: string; tenantId: string; returnOrderId: string }[]
        >`SELECT * FROM public.orca_reverse_tracking_due()`,
    );
    let processed = 0,
      failed = 0;
    for (const row of rows) {
      const job = {
        tenantId: row.tenantId,
        packageId: row.returnOrderId,
        returnOrderId: row.returnOrderId,
      };
      try {
        const update = await this.service.track(job);
        await this.db.withOrcaContext(
          { ...this.dispatch.context(job), action: 'shipment.update' },
          (tx) =>
            tx.$executeRaw`SELECT public.orca_reverse_tracking_apply(${row.id}::uuid,${update.status},${update.eventTime}::timestamptz,${update.eventCode})`,
        );
        processed++;
      } catch {
        failed++;
        await this.db.withOrcaContext(
          { ...this.dispatch.context(job), action: 'shipment.update' },
          (tx) =>
            tx.$executeRaw`SELECT public.orca_reverse_tracking_failure(${row.id}::uuid)`,
        );
      }
    }
    return { processed, failed };
  }
}
