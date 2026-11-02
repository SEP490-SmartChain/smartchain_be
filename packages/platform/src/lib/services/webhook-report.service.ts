import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import type { CursorPaginatedData } from '@orca/shared';

import { ReportClock, reportError, reportRange } from '../domain/report-range';
import {
  DELIVERY_STATUSES,
  type WebhookDeliveryEntryDto,
  type WebhookDeliverySummaryDto,
  type WebhookReportQueryDto,
} from '../dto/webhook-report.dto';

/** Read model uses existing live health-report RLS; payloads, URLs and secrets are never selected. */
@Injectable()
export class WebhookReportService {
  constructor(
    private readonly db: PrismaService,
    private readonly clock: ReportClock,
  ) {}

  private async authorize(
    tx: Prisma.TransactionClient,
    context: OrcaDatabaseContext,
  ): Promise<void> {
    if (context.action !== 'report_health.read')
      throw reportError(
        'REPORT_SCOPE_DENIED',
        'Webhook report authority required.',
        'AUTHORIZATION',
      );
    const [row] = await tx.$queryRaw<
      { allowed: boolean }[]
    >`SELECT orca_report_authorized(${context.action}) AS allowed`;
    if (!row?.allowed)
      throw reportError(
        'REPORT_SCOPE_DENIED',
        'Live webhook report authority required.',
        'AUTHORIZATION',
      );
  }

  async summary(
    context: OrcaDatabaseContext,
    query: WebhookReportQueryDto,
  ): Promise<WebhookDeliverySummaryDto> {
    const range = reportRange(query, this.clock.now());
    return this.db.withOrcaActor(context, async (tx) => {
      await this.authorize(tx, context);
      const rows = await tx.webhookDelivery.groupBy({
        by: ['status'],
        where: {
          createdAt: { gte: range.start, lt: range.end },
          ...(query.warehouseId
            ? { event: { warehouseId: query.warehouseId } }
            : {}),
        },
        _count: { _all: true },
      });
      const counts = Object.fromEntries(
        DELIVERY_STATUSES.map((s) => [
          s,
          String(rows.find((r) => r.status === s)?._count._all ?? 0),
        ]),
      );
      return {
        from: range.from,
        to: range.to,
        total: Object.values(counts)
          .reduce((n, v) => n + BigInt(v), 0n)
          .toString(),
        counts,
      };
    });
  }

  async list(
    context: OrcaDatabaseContext,
    query: WebhookReportQueryDto,
  ): Promise<CursorPaginatedData<WebhookDeliveryEntryDto>> {
    const range = reportRange(query, this.clock.now());
    return this.db.withOrcaActor(context, async (tx) => {
      await this.authorize(tx, context);
      const rows = await tx.webhookDelivery.findMany({
        where: {
          createdAt: { gte: range.start, lt: range.end },
          ...(query.status ? { status: query.status } : {}),
          ...(query.cursor ? { id: { gt: query.cursor } } : {}),
          ...(query.warehouseId
            ? { event: { warehouseId: query.warehouseId } }
            : {}),
        },
        select: {
          id: true,
          eventId: true,
          endpointId: true,
          status: true,
          attempts: true,
          responseCode: true,
          nextAttemptAt: true,
          createdAt: true,
        },
        orderBy: { id: 'asc' },
        take: query.limit + 1,
      });
      const items = rows.slice(0, query.limit).map((row) => ({
        ...row,
        createdAt: row.createdAt.toISOString(),
        nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
      }));
      const hasNext = rows.length > query.limit;
      return {
        items,
        pagination: {
          limit: query.limit,
          hasNext,
          nextCursor: hasNext ? (items.at(-1)?.id ?? null) : null,
        },
      };
    });
  }
}
