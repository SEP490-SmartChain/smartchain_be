import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma, RateCollectionStatus } from '@prisma/client';
import { PrismaService } from '@orca/db';
import { RealtimeEventBusPort } from '@orca/shared';

import {
  DEFAULT_RATE_CHANGE_THRESHOLD_PCT,
  detectPriceChanges,
  type ObservedPrice,
} from '../domain/rate-change';

const SCOPE = 'rate_collection';
const MAX_ROWS = 5000;

@Injectable()
export class RateChangeDetectionService {
  constructor(
    private readonly db: PrismaService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  /** Compares a finished collection with the previous finished one of the same carrier account. */
  async detect(
    collectionJobId: string,
    thresholdPct = DEFAULT_RATE_CHANGE_THRESHOLD_PCT,
  ): Promise<{ alerts: number }> {
    const job = await this.db.withSystemJobContext(
      SCOPE,
      'carrier_purchase.read',
      (tx) =>
        tx.rateCollectionJob.findFirst({
          where: {
            id: collectionJobId,
            status: {
              in: [
                RateCollectionStatus.SUCCEEDED,
                RateCollectionStatus.PARTIAL,
              ],
            },
          },
          select: {
            id: true,
            carrierAccountId: true,
            startedAt: true,
            isSample: true,
          },
        }),
    );
    if (!job?.carrierAccountId) return { alerts: 0 };
    const previous = await this.db.withSystemJobContext(
      SCOPE,
      'carrier_purchase.read',
      (tx) =>
        tx.rateCollectionJob.findFirst({
          where: {
            carrierAccountId: job.carrierAccountId,
            id: { not: job.id },
            status: {
              in: [
                RateCollectionStatus.SUCCEEDED,
                RateCollectionStatus.PARTIAL,
              ],
            },
            startedAt: { lt: job.startedAt },
            quoteObservations: { some: { quotedPriceVnd: { not: null } } },
          },
          orderBy: { startedAt: 'desc' },
          select: { id: true },
        }),
    );
    if (!previous) return { alerts: 0 };

    const load = (jobId: string): Promise<ObservedPrice[]> =>
      this.db.withSystemJobContext(
        SCOPE,
        'carrier_purchase.read',
        async (tx) => {
          const rows = await tx.rateQuoteObservation.findMany({
            where: {
              collectionJobId: jobId,
              errorCode: null,
              isDeliverable: true,
              quotedPriceVnd: { not: null },
            },
            select: {
              scenarioId: true,
              carrierId: true,
              serviceId: true,
              quotedPriceVnd: true,
            },
            take: MAX_ROWS,
          });
          return rows.map((row) => ({
            scenarioId: row.scenarioId,
            carrierId: row.carrierId,
            serviceId: row.serviceId,
            priceVnd: Number(row.quotedPriceVnd),
          }));
        },
      );
    const [before, now] = await Promise.all([load(previous.id), load(job.id)]);
    const changes = detectPriceChanges(before, now, thresholdPct);
    if (!changes.length) return { alerts: 0 };

    const rows: Prisma.RateChangeAlertCreateManyInput[] = changes.map(
      (change) => ({
        collectionJobId: job.id,
        previousJobId: previous.id,
        scenarioId: change.scenarioId,
        carrierId: change.carrierId,
        serviceId: change.serviceId,
        oldPriceVnd: new Prisma.Decimal(change.oldPriceVnd),
        newPriceVnd: new Prisma.Decimal(change.newPriceVnd),
        deltaPct: new Prisma.Decimal(change.deltaPct),
        thresholdPct: new Prisma.Decimal(thresholdPct),
        isSample: job.isSample,
      }),
    );
    const created = await this.db.withSystemJobContext(
      SCOPE,
      'carrier_purchase.create',
      (tx) =>
        tx.rateChangeAlert.createMany({ data: rows, skipDuplicates: true }),
    );
    if (created.count > 0) {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `rate-change-alert:${job.id}`,
          topic: 'rate.change_alert_created',
          payload: {
            collectionJobId: job.id,
            previousJobId: previous.id,
            alertCount: created.count,
          },
        })
        .catch(() => undefined);
    }
    return { alerts: created.count };
  }
}
