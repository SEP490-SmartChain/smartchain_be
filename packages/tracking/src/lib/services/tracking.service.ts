import { Injectable } from '@nestjs/common';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { ApplicationError } from '@orca/shared';

import type { TrackingQueryDto } from '../dto/tracking-query.dto';

export interface TrackingTimeline {
  readonly items: readonly {
    readonly id: string;
    readonly eventCode: string;
    readonly standardStatus: string;
    readonly eventTime: Date;
    readonly isApplied: boolean;
    readonly ignoreReason: string | null;
    readonly reasonCode?: string | null;
    readonly hubCode?: string | null;
    readonly hubName?: string | null;
    readonly attemptNo?: number | null;
    readonly weightGram?: number | null;
    readonly courier?: {
      readonly externalCode: string;
      readonly displayName: string;
      readonly phoneMasked: string;
      readonly vehiclePlate: string;
    } | null;
  }[];
  readonly pagination: {
    readonly limit: number;
    readonly hasNext: boolean;
    readonly nextCursor: string | null;
  };
}

@Injectable()
export class TrackingService {
  constructor(private readonly db: PrismaService) {}

  /** Read model only: the owning shipment's RLS is authoritative; no raw carrier text or money. */
  async timeline(
    context: OrcaDatabaseContext,
    shipmentId: string,
    query: TrackingQueryDto,
  ): Promise<TrackingTimeline> {
    return this.db.withOrcaActor(
      { ...context, action: 'shipment.read' },
      async (tx) => {
        const shipment = await tx.shipment.findFirst({
          where: {
            id: shipmentId,
            ...(context.actorScope === 'TENANT'
              ? { tenantId: context.tenantId }
              : {}),
          },
          select: { id: true, tenantId: true },
        });
        if (!shipment)
          throw new ApplicationError({
            category: 'NOT_FOUND',
            code: 'TRACKING.SHIPMENT_NOT_FOUND',
            message: 'Shipment unavailable.',
          });
        const where = { shipmentId, tenantId: shipment.tenantId };
        if (
          query.cursor &&
          !(await tx.trackingEvent.findFirst({
            where: { ...where, id: query.cursor },
            select: { id: true },
          }))
        ) {
          throw new ApplicationError({
            category: 'VALIDATION',
            code: 'TRACKING.INVALID_CURSOR',
            message: 'Invalid timeline cursor.',
          });
        }
        const rows = await tx.trackingEvent.findMany({
          where,
          orderBy: [{ eventTime: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
          ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
          select: {
            id: true,
            eventCode: true,
            standardStatus: true,
            eventTime: true,
            isApplied: true,
            ignoreReason: true,
            reasonCode: true,
            hubCode: true,
            hubName: true,
            attemptNo: true,
            weightGram: true,
            courier: {
              select: {
                externalCode: true,
                displayName: true,
                phoneMasked: true,
                vehiclePlate: true,
              },
            },
          },
        });
        return {
          items: rows.slice(0, query.limit),
          pagination: {
            limit: query.limit,
            hasNext: rows.length > query.limit,
            nextCursor:
              rows.length > query.limit
                ? (rows[query.limit - 1]?.id ?? null)
                : null,
          },
        };
      },
    );
  }
}
