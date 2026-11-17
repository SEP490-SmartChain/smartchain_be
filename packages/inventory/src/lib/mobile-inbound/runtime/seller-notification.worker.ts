import { Inject, Injectable, Optional } from '@nestjs/common';

import {
  CONTENT_PERSISTENCE_TOKEN,
  MOBILE_CLOCK_TOKEN,
  MobileInboundDomainError,
  type ContentPersistence,
  type MobileClockPort,
  type NotificationOutboxDoc,
} from '../shared';
import {
  MOBILE_INBOUND_REPOSITORY,
  ContentPersistenceMobileInboundRepository,
  type MobileInboundRepository,
} from './mobile-inbound.repository';

export const SELLER_NOTIFICATION_TRANSPORT = Symbol(
  'SELLER_NOTIFICATION_TRANSPORT',
);

export interface SellerDiscrepancyNotification {
  readonly eventType: 'inbound.discrepancy.seller_notified';
  readonly asnId: string;
  readonly asnCode: string;
  readonly receiptId: string;
  readonly discrepancyId: string;
  readonly inboundLineId: string;
  readonly sku: string;
  readonly declaredQty: number;
  readonly actualReceivedQty: number;
  readonly qty: number;
  readonly reason: string;
  readonly sellerName: string;
  readonly occurredAt: string;
}

export interface SellerNotificationTransport {
  send(notification: SellerDiscrepancyNotification): Promise<void>;
}

export interface SellerNotificationRunResult {
  readonly processed: number;
  readonly published: number;
  readonly failed: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readString(
  record: Record<string, unknown>,
  field: string,
): string | null {
  const value = record[field];
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function readNumber(
  record: Record<string, unknown>,
  field: string,
): number | null {
  const value = record[field];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseNotification(
  row: NotificationOutboxDoc,
): SellerDiscrepancyNotification | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.payloadJson);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) {
    return null;
  }

  const asnId = readString(parsed, 'asnId');
  const asnCode = readString(parsed, 'asnCode');
  const receiptId = readString(parsed, 'receiptId');
  const discrepancyId = readString(parsed, 'discrepancyId') ?? row.aggregateId;
  const inboundLineId = readString(parsed, 'inboundLineId');
  const sku = readString(parsed, 'sku');
  const reason = readString(parsed, 'reason');
  const sellerName = readString(parsed, 'sellerName');
  const occurredAt = readString(parsed, 'occurredAt') ?? row.createdAt;
  const declaredQty = readNumber(parsed, 'declaredQty');
  const actualReceivedQty = readNumber(parsed, 'actualReceivedQty');
  const qty = readNumber(parsed, 'qty');

  if (
    parsed['eventType'] !== 'inbound.discrepancy.seller_notified' ||
    asnId === null ||
    asnCode === null ||
    receiptId === null ||
    inboundLineId === null ||
    sku === null ||
    reason === null ||
    sellerName === null ||
    declaredQty === null ||
    actualReceivedQty === null ||
    qty === null
  ) {
    return null;
  }

  return {
    eventType: 'inbound.discrepancy.seller_notified',
    asnId,
    asnCode,
    receiptId,
    discrepancyId,
    inboundLineId,
    sku,
    declaredQty,
    actualReceivedQty,
    qty,
    reason,
    sellerName,
    occurredAt,
  };
}

/**
 * C11 worker: publishes queued seller discrepancy notifications.
 *
 * The outbox row is marked published only after the transport confirms the
 * send. If the process dies after send but before the update, the next run
 * re-sends; the transport must therefore be idempotent by discrepancyId.
 */
function requirePersistence(
  persistence: ContentPersistence | null,
): ContentPersistence {
  if (!persistence) {
    throw new Error(
      'Mobile inbound requires CONTENT_PERSISTENCE_TOKEN or MOBILE_INBOUND_REPOSITORY.',
    );
  }
  return persistence;
}

@Injectable()
export class SellerNotificationWorker {
  private readonly repository: MobileInboundRepository;

  constructor(
    @Optional()
    @Inject(CONTENT_PERSISTENCE_TOKEN)
    persistence: ContentPersistence | null,
    @Inject(MOBILE_CLOCK_TOKEN)
    private readonly clock: MobileClockPort,
    @Inject(SELLER_NOTIFICATION_TRANSPORT)
    private readonly transport: SellerNotificationTransport,
    @Optional()
    @Inject(MOBILE_INBOUND_REPOSITORY)
    repository?: MobileInboundRepository,
  ) {
    this.repository =
      repository ??
      new ContentPersistenceMobileInboundRepository(
        requirePersistence(persistence),
      );
  }

  async runOnce(limit = 50): Promise<SellerNotificationRunResult> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new MobileInboundDomainError(
        400,
        'INBOUND.MOBILE_INVALID_INPUT',
        'limit phải là số nguyên từ 1 đến 1000.',
      );
    }

    const batch = await this.repository.findPendingSellerNotifications(limit);

    let published = 0;
    let failed = 0;

    for (const row of batch) {
      const notification = parseNotification(row);
      if (!notification) {
        failed += 1;
        continue;
      }

      try {
        await this.transport.send(notification);
      } catch {
        failed += 1;
        continue;
      }

      const publishedAt = this.clock.nowIso();
      await this.repository.markOutboxPublished(row.id, publishedAt);
      published += 1;
    }

    return { processed: batch.length, published, failed };
  }
}
