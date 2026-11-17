import { Inject, Injectable, Optional } from '@nestjs/common';

import {
  CONTENT_PERSISTENCE_TOKEN,
  MOBILE_CLOCK_TOKEN,
  MobileInboundDomainError,
  assertRevision,
  assertUuidV4,
  assertWarehouseStaffScope,
  contentHash,
  createdFields,
  newDocumentId,
  revisionedFields,
  type ContentPersistence,
  type InboundDiscrepancyDoc,
  type InboundLineDoc,
  type InboundReceiptDoc,
  type InboundShipmentDoc,
  type MobileActorPrincipal,
  type MobileClockPort,
  type MobileCountSubmissionResultDto,
  type MobileInspectionOutcome,
  type ReceiptCountDoc,
  type ReceivingRecordDoc,
  type SubmitMobileCountDto,
  type SubmitMobileCountLineInput,
} from '../../shared';
import {
  MOBILE_INBOUND_REPOSITORY,
  ContentPersistenceMobileInboundRepository,
  type MobileInboundRepository,
} from '../../runtime/mobile-inbound.repository';

const ASN_NOT_FOUND_MESSAGE = 'Không tìm thấy phiếu gửi hàng';
const RECEIPT_STATE_MESSAGE = 'Phiên nhận hàng không ở trạng thái kiểm đếm.';
const SELLER_NOTIFICATION_EVENT = 'inbound.discrepancy.seller_notified';
const SELLER_NOTIFICATION_KEY_SUFFIX = ':seller-notified:';
const MIN_DISCREPANCY_NOTE_LENGTH = 3;
const MAX_DISCREPANCY_NOTE_LENGTH = 1000;

function invalidInput(
  message: string,
  details?: Record<string, unknown>,
): MobileInboundDomainError {
  return new MobileInboundDomainError(
    400,
    'INBOUND.MOBILE_INVALID_INPUT',
    message,
    details,
  );
}

function asnNotFound(
  asnId: string,
  warehouseId: string,
): MobileInboundDomainError {
  return new MobileInboundDomainError(
    404,
    'INBOUND.ASN_NOT_FOUND',
    ASN_NOT_FOUND_MESSAGE,
    { asnId, warehouseId },
  );
}

function receiptStateInvalid(
  details: Record<string, unknown>,
): MobileInboundDomainError {
  return new MobileInboundDomainError(
    409,
    'INBOUND.RECEIPT_STATE_INVALID',
    RECEIPT_STATE_MESSAGE,
    details,
  );
}

function idempotencyConflict(operationKey: string): MobileInboundDomainError {
  return new MobileInboundDomainError(
    409,
    'INBOUND.IDEMPOTENCY_CONFLICT',
    'operationKey đã được sử dụng cho một phiên nhận hàng khác.',
    { operationKey },
  );
}

function assertOutcome(outcome: MobileInspectionOutcome): void {
  if (outcome !== 'MATCHED' && outcome !== 'DISCREPANCY') {
    throw invalidInput('outcome phải là MATCHED hoặc DISCREPANCY.', {
      field: 'outcome',
    });
  }
}

interface ValidatedCountLine {
  readonly line: InboundLineDoc;
  readonly input: SubmitMobileCountLineInput;
}

interface PreparedCountLine {
  readonly line: InboundLineDoc;
  readonly input: SubmitMobileCountLineInput;
  readonly count: ReceiptCountDoc;
  readonly record: ReceivingRecordDoc;
}

type CountOutcomePlan =
  | { readonly outcome: 'MATCHED' }
  | { readonly outcome: 'DISCREPANCY'; readonly reason: string };

interface ResultFallback {
  readonly countedByUserId: string;
  readonly countedAt: string;
  readonly videoEvidenceId: string;
}

function validateDiscrepancyNote(note: string | undefined): string {
  const trimmed = (note ?? '').trim();
  if (
    trimmed.length < MIN_DISCREPANCY_NOTE_LENGTH ||
    trimmed.length > MAX_DISCREPANCY_NOTE_LENGTH
  ) {
    throw invalidInput(
      `Ghi chú sai lệch phải có từ ${MIN_DISCREPANCY_NOTE_LENGTH} đến ${MAX_DISCREPANCY_NOTE_LENGTH} ký tự.`,
      {
        field: 'discrepancyNote',
        minLength: MIN_DISCREPANCY_NOTE_LENGTH,
        maxLength: MAX_DISCREPANCY_NOTE_LENGTH,
      },
    );
  }
  return trimmed;
}

function validateCountLines(
  lines: readonly InboundLineDoc[],
  submittedLines: readonly SubmitMobileCountLineInput[],
): readonly ValidatedCountLine[] {
  if (!Array.isArray(submittedLines)) {
    throw invalidInput('Danh sách dòng kiểm đếm không hợp lệ.', {
      field: 'lines',
    });
  }

  const knownLineIds = new Set(lines.map((line) => line.id));
  const seenLineIds = new Set<string>();
  const byLineId = new Map<string, SubmitMobileCountLineInput>();
  const duplicateLineIds: string[] = [];
  const unknownLineIds: string[] = [];
  const invalidQtyLineIds: string[] = [];

  for (const submitted of submittedLines) {
    const lineId = submitted.inboundLineId;
    if (!knownLineIds.has(lineId)) {
      unknownLineIds.push(lineId);
      continue;
    }
    if (seenLineIds.has(lineId)) {
      duplicateLineIds.push(lineId);
      continue;
    }
    seenLineIds.add(lineId);
    if (
      !Number.isInteger(submitted.actualReceivedQty) ||
      submitted.actualReceivedQty < 0
    ) {
      invalidQtyLineIds.push(lineId);
    }
    byLineId.set(lineId, submitted);
  }

  const missingLineIds = lines
    .filter((line) => !seenLineIds.has(line.id))
    .map((line) => line.id);

  if (
    duplicateLineIds.length > 0 ||
    unknownLineIds.length > 0 ||
    missingLineIds.length > 0 ||
    invalidQtyLineIds.length > 0
  ) {
    throw invalidInput(
      'Danh sách dòng kiểm đếm không khớp với phiếu gửi hàng.',
      {
        duplicateLineIds,
        unknownLineIds,
        missingLineIds,
        invalidQtyLineIds,
      },
    );
  }

  return lines.map((line) => {
    const submitted = byLineId.get(line.id);
    if (!submitted) {
      throw invalidInput('Thiếu dòng kiểm đếm cho phiếu gửi hàng.', {
        inboundLineId: line.id,
      });
    }
    return { line, input: submitted };
  });
}

function resolveOutcomePlan(
  input: SubmitMobileCountDto,
  varianceLines: readonly ValidatedCountLine[],
): CountOutcomePlan {
  if (input.outcome === 'MATCHED') {
    if (varianceLines.length > 0) {
      throw new MobileInboundDomainError(
        422,
        'INBOUND.MATCHED_QTY_MISMATCH',
        'Số lượng thực nhận phải khớp số lượng khai báo khi kết quả là MATCHED.',
        {
          lines: varianceLines.map(({ line, input: lineInput }) => ({
            inboundLineId: line.id,
            declaredQty: line.declaredQty,
            actualReceivedQty: lineInput.actualReceivedQty,
          })),
        },
      );
    }
    return { outcome: 'MATCHED' };
  }

  const reason = validateDiscrepancyNote(input.discrepancyNote);
  if (varianceLines.length === 0) {
    throw new MobileInboundDomainError(
      422,
      'INBOUND.DISCREPANCY_WITHOUT_VARIANCE',
      'Cần ít nhất một dòng có số lượng thực nhận khác số lượng khai báo.',
      { lines: input.lines.map((line) => line.inboundLineId) },
    );
  }
  return { outcome: 'DISCREPANCY', reason };
}

function normalizeSubmission(
  input: SubmitMobileCountDto,
  lines: readonly InboundLineDoc[],
  discrepancyReason: string | null,
): unknown {
  const byLineId = new Map(
    input.lines.map((line) => [line.inboundLineId, line]),
  );

  return {
    operationKey: input.operationKey,
    expectedReceiptVersion: input.expectedReceiptVersion,
    videoEvidenceId: input.videoEvidenceId,
    outcome: input.outcome,
    discrepancyNote: discrepancyReason,
    lines: lines.map((line) => {
      const submitted = byLineId.get(line.id);
      return {
        inboundLineId: line.id,
        actualReceivedQty: submitted?.actualReceivedQty ?? null,
        lotCode: submitted?.lotCode ?? null,
        manufacturedOn: submitted?.manufacturedOn ?? null,
        expiresOn: submitted?.expiresOn ?? null,
        lineNote: submitted?.lineNote ?? null,
      };
    }),
  };
}

function prepareCountLines(
  asn: InboundShipmentDoc,
  receipt: InboundReceiptDoc,
  warehouseId: string,
  actor: MobileActorPrincipal,
  input: SubmitMobileCountDto,
  validatedLines: readonly ValidatedCountLine[],
  now: string,
  payloadHash: string,
): readonly PreparedCountLine[] {
  return validatedLines.map(({ line, input: lineInput }) => {
    const varianceQty = lineInput.actualReceivedQty - line.declaredQty;
    const count: ReceiptCountDoc = {
      id: newDocumentId(),
      tenantId: asn.tenantId,
      warehouseId,
      receiptId: receipt.id,
      inboundLineId: line.id,
      declaredQtySnapshot: line.declaredQty,
      receivedQty: lineInput.actualReceivedQty,
      varianceQty,
      operationKey: input.operationKey,
      payloadHash,
      countedByPlatformUserId: actor.platformUserId,
      countedAt: now,
      receiptVersion: receipt.version,
      receivingRound: receipt.receivingRound,
    };
    const record: ReceivingRecordDoc = {
      id: newDocumentId(),
      tenantId: asn.tenantId,
      warehouseId,
      receiptId: receipt.id,
      countId: count.id,
      inboundLineId: line.id,
      lotId: newDocumentId(),
      lotCode: lineInput.lotCode ?? line.declaredLotCode ?? `LOT-${line.sku}`,
      receivedQty: lineInput.actualReceivedQty,
      // A quantity difference does not make the physically received units
      // damaged. They remain accepted; only damaged units are quarantined.
      acceptedQty: lineInput.actualReceivedQty,
      quarantinedQty: 0,
      rejectedQty: 0,
      qcState: 'APPROVED',
      receivedByPlatformUserId: actor.platformUserId,
      receivedAt: now,
      operationKey: input.operationKey,
      evidenceKey: input.videoEvidenceId,
    };
    return { line, input: lineInput, count, record };
  });
}

function buildCountResult(
  asn: InboundShipmentDoc,
  receipt: InboundReceiptDoc,
  lines: readonly InboundLineDoc[],
  counts: readonly ReceiptCountDoc[],
  records: readonly ReceivingRecordDoc[],
  discrepancies: readonly InboundDiscrepancyDoc[],
  fallback: ResultFallback,
): MobileCountSubmissionResultDto {
  const countsByLineId = new Map(
    counts.map((count) => [count.inboundLineId, count]),
  );
  const recordsByLineId = new Map(
    records.map((record) => [record.inboundLineId, record]),
  );
  const discrepanciesByLineId = new Map(
    discrepancies.map((discrepancy) => [
      discrepancy.inboundLineId,
      discrepancy,
    ]),
  );
  const firstCount = counts[0];
  const firstRecord = records[0];
  const firstDiscrepancy = discrepancies[0];
  const outcome: MobileInspectionOutcome =
    discrepancies.length > 0 ? 'DISCREPANCY' : 'MATCHED';

  return {
    asnId: asn.id,
    receiptId: receipt.id,
    receiptVersion: receipt.version,
    outcome,
    receiptStatus: receipt.status,
    videoEvidenceId:
      firstDiscrepancy?.videoEvidenceId ??
      firstRecord?.evidenceKey ??
      fallback.videoEvidenceId,
    sellerNotified: outcome === 'DISCREPANCY',
    countedByUserId:
      firstCount?.countedByPlatformUserId ?? fallback.countedByUserId,
    countedAt: firstCount?.countedAt ?? fallback.countedAt,
    lines: lines.map((line) => {
      const count = countsByLineId.get(line.id);
      const record = recordsByLineId.get(line.id);
      if (!count || !record) {
        throw receiptStateInvalid({
          receiptId: receipt.id,
          inboundLineId: line.id,
        });
      }
      const discrepancy = discrepanciesByLineId.get(line.id);
      return {
        inboundLineId: line.id,
        receivingRecordId: record.id,
        sku: line.sku,
        productName: line.productName,
        declaredQty: count.declaredQtySnapshot,
        receivedQty: count.receivedQty,
        varianceQty: count.varianceQty,
        discrepancyStatus: discrepancy?.status ?? 'NONE',
      };
    }),
  };
}

/**
 * C05 — ghi nhận kết quả kiểm đếm thực tế cho toàn bộ dòng SKU của một phiên
 * nhận hàng.
 *
 * Bất biến: `InboundLineDoc.declaredQty` là số người bán khai báo và không bao
 * giờ bị ghi đè. Số thực nhận chỉ được lưu trong `ReceiptCountDoc` /
 * `ReceivingRecordDoc`; khi có sai lệch, hàng vào quarantine và một sự kiện
 * outbox được ghi trong cùng transaction để Worker báo người bán.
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
export class CountDiscrepancyService {
  private readonly repository: MobileInboundRepository;

  constructor(
    @Optional()
    @Inject(CONTENT_PERSISTENCE_TOKEN)
    persistence: ContentPersistence | null,
    @Inject(MOBILE_CLOCK_TOKEN)
    private readonly clock: MobileClockPort,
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

  async submitCount(
    actor: MobileActorPrincipal,
    warehouseId: string,
    asnId: string,
    input: SubmitMobileCountDto,
  ): Promise<MobileCountSubmissionResultDto> {
    assertWarehouseStaffScope(actor, warehouseId);
    assertUuidV4(input.operationKey, 'operationKey');
    assertOutcome(input.outcome);
    if (!Number.isInteger(input.expectedReceiptVersion)) {
      throw invalidInput('expectedReceiptVersion phải là số nguyên.', {
        field: 'expectedReceiptVersion',
      });
    }

    return this.repository.runInTransaction(async (repository) => {
      const asn = await repository.findShipmentById(warehouseId, asnId);
      if (!asn) {
        throw asnNotFound(asnId, warehouseId);
      }

      const lines = await repository.findLinesByShipment(asn.id);
      const receivingReceipt = await repository.findReceivingReceipt(asn.id);
      const replayedCounts = await repository.findReceiptCountsByRequestKey(
        input.operationKey,
      );

      if (replayedCounts.length > 0) {
        return this.replayResult(
          repository,
          asn,
          receivingReceipt,
          lines,
          input,
          actor,
          replayedCounts,
        );
      }

      if (!receivingReceipt) {
        throw receiptStateInvalid({ asnId: asn.id });
      }

      assertRevision(receivingReceipt.version, input.expectedReceiptVersion);
      await this.assertVideoEvidence(
        repository,
        asn,
        receivingReceipt,
        input.videoEvidenceId,
      );

      const validatedLines = validateCountLines(lines, input.lines);
      const varianceLines = validatedLines.filter(
        ({ line, input: lineInput }) =>
          lineInput.actualReceivedQty !== line.declaredQty,
      );
      const plan = resolveOutcomePlan(input, varianceLines);

      const now = this.clock.nowIso();
      const payloadHash = contentHash(
        normalizeSubmission(
          input,
          lines,
          plan.outcome === 'DISCREPANCY' ? plan.reason : null,
        ),
      );
      const preparedLines = prepareCountLines(
        asn,
        receivingReceipt,
        warehouseId,
        actor,
        input,
        validatedLines,
        now,
        payloadHash,
      );

      for (const prepared of preparedLines) {
        await repository.insertReceiptCount(prepared.count);
        await repository.insertReceivingRecord(prepared.record);
      }

      const updatedReceipt = await repository.updateReceipt(
        receivingReceipt.id,
        (current) => ({
          ...current,
          status:
            plan.outcome === 'MATCHED'
              ? 'COUNTED'
              : 'AWAITING_SELLER_CONFIRMATION',
          completedAt: null,
          ...revisionedFields(current.version, now),
        }),
      );

      const discrepancies: InboundDiscrepancyDoc[] = [];
      if (plan.outcome === 'DISCREPANCY') {
        for (const prepared of preparedLines) {
          if (prepared.input.actualReceivedQty === prepared.line.declaredQty) {
            continue;
          }
          const discrepancy = await this.createDiscrepancy(
            repository,
            asn,
            updatedReceipt,
            prepared,
            plan.reason,
            input.videoEvidenceId,
            now,
          );
          discrepancies.push(discrepancy);
        }
      }

      return buildCountResult(
        asn,
        updatedReceipt,
        lines,
        preparedLines.map((prepared) => prepared.count),
        preparedLines.map((prepared) => prepared.record),
        discrepancies,
        {
          countedByUserId: actor.platformUserId,
          countedAt: now,
          videoEvidenceId: input.videoEvidenceId,
        },
      );
    });
  }

  private async replayResult(
    repository: MobileInboundRepository,
    asn: InboundShipmentDoc,
    receivingReceipt: InboundReceiptDoc | null,
    lines: readonly InboundLineDoc[],
    input: SubmitMobileCountDto,
    actor: MobileActorPrincipal,
    replayedCounts: readonly ReceiptCountDoc[],
  ): Promise<MobileCountSubmissionResultDto> {
    const firstReplayedCount = replayedCounts[0];
    if (!firstReplayedCount) {
      throw idempotencyConflict(input.operationKey);
    }
    const replayedReceipt = await repository.findReceiptById(
      firstReplayedCount.receiptId,
    );
    const belongsToAsn =
      replayedReceipt !== null &&
      replayedReceipt.inboundShipmentId === asn.id &&
      replayedReceipt.warehouseId === asn.warehouseId &&
      replayedReceipt.tenantId === asn.tenantId;
    const isCurrentReceipt =
      receivingReceipt === null ||
      (replayedReceipt !== null && replayedReceipt.id === receivingReceipt.id);

    if (!replayedReceipt || !belongsToAsn || !isCurrentReceipt) {
      throw idempotencyConflict(input.operationKey);
    }

    const [counts, records, discrepancies] = await Promise.all([
      repository.findReceiptCountsForRequest(
        replayedReceipt.id,
        input.operationKey,
      ),
      repository.findReceivingRecordsForRequest(
        replayedReceipt.id,
        input.operationKey,
      ),
      repository.findDiscrepanciesForRequest(
        replayedReceipt.id,
        input.operationKey,
      ),
    ]);

    return buildCountResult(
      asn,
      replayedReceipt,
      lines,
      counts,
      records,
      discrepancies,
      {
        countedByUserId: actor.platformUserId,
        countedAt: this.clock.nowIso(),
        videoEvidenceId: input.videoEvidenceId,
      },
    );
  }

  private async createDiscrepancy(
    repository: MobileInboundRepository,
    asn: InboundShipmentDoc,
    receipt: InboundReceiptDoc,
    prepared: PreparedCountLine,
    reason: string,
    videoEvidenceId: string,
    now: string,
  ): Promise<InboundDiscrepancyDoc> {
    const actualReceivedQty = prepared.input.actualReceivedQty;
    const declaredQty = prepared.line.declaredQty;
    const qty = Math.abs(actualReceivedQty - declaredQty);
    const operationKey = `${prepared.count.operationKey}${SELLER_NOTIFICATION_KEY_SUFFIX}${prepared.line.id}`;
    const discrepancy: InboundDiscrepancyDoc = {
      id: newDocumentId(),
      tenantId: asn.tenantId,
      warehouseId: receipt.warehouseId,
      receiptId: receipt.id,
      inboundLineId: prepared.line.id,
      receivingRecordId: prepared.record.id,
      discrepancyType: actualReceivedQty < declaredQty ? 'SHORTAGE' : 'OVERAGE',
      declaredQty,
      actualReceivedQty,
      qty,
      reason,
      status: 'AWAITING_SELLER_CONFIRMATION',
      videoEvidenceId,
      reportedByPlatformUserId: prepared.record.receivedByPlatformUserId,
      sellerNotifiedAt: now,
      sellerAcknowledgedAt: null,
      operationKey,
      ...createdFields(now),
    };
    await repository.insertDiscrepancy(discrepancy);

    const eventPayload = {
      eventType: SELLER_NOTIFICATION_EVENT,
      asnId: asn.id,
      asnCode: asn.asnCode,
      receiptId: receipt.id,
      discrepancyId: discrepancy.id,
      inboundLineId: prepared.line.id,
      sku: prepared.line.sku,
      declaredQty,
      actualReceivedQty,
      qty,
      // Trường bổ sung giữ dấu thiếu/thừa để nội dung thông báo seller rõ ràng.
      varianceQty: actualReceivedQty - declaredQty,
      reason,
      sellerName: asn.sellerName,
      occurredAt: now,
    };
    await repository.insertNotificationOutbox({
      id: newDocumentId(),
      tenantId: asn.tenantId,
      warehouseId: receipt.warehouseId,
      eventType: SELLER_NOTIFICATION_EVENT,
      aggregateId: discrepancy.id,
      payloadJson: JSON.stringify(eventPayload),
      operationKey,
      createdAt: now,
      publishedAt: null,
    });

    return discrepancy;
  }

  private async assertVideoEvidence(
    repository: MobileInboundRepository,
    asn: InboundShipmentDoc,
    receipt: InboundReceiptDoc,
    videoEvidenceId: string,
  ): Promise<void> {
    assertUuidV4(videoEvidenceId, 'videoEvidenceId');
    const evidence = await repository.findEvidenceForReceipt(
      receipt.id,
      videoEvidenceId,
    );

    if (
      !evidence ||
      evidence.warehouseId !== receipt.warehouseId ||
      evidence.tenantId !== asn.tenantId
    ) {
      throw new MobileInboundDomainError(
        409,
        'INBOUND.VIDEO_EVIDENCE_NOT_FOUND',
        'Không tìm thấy video bằng chứng cho phiên nhận hàng.',
        { videoEvidenceId, receiptId: receipt.id },
      );
    }
    if (evidence.verifiedAt === null) {
      throw new MobileInboundDomainError(
        409,
        'INBOUND.VIDEO_EVIDENCE_NOT_VERIFIED',
        'Video bằng chứng chưa được xác nhận.',
        { videoEvidenceId, receiptId: receipt.id },
      );
    }
  }
}
