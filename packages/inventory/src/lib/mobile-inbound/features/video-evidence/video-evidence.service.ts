import { Inject, Injectable, Optional } from '@nestjs/common';

import {
  CONTENT_PERSISTENCE_TOKEN,
  MOBILE_CLOCK_TOKEN,
  MobileInboundDomainError,
  assertUuidV4,
  assertWarehouseStaffScope,
  newDocumentId,
  type ConfirmMobileVideoResponseDto,
  type ContentPersistence,
  type InboundReceiptDoc,
  type InboundShipmentDoc,
  type MobileActorPrincipal,
  type MobileClockPort,
  type PresignMobileVideoDto,
  type PresignMobileVideoResponseDto,
  type ReceiptEvidenceDoc,
} from '../../shared';
import {
  MOBILE_INBOUND_REPOSITORY,
  ContentPersistenceMobileInboundRepository,
  type MobileInboundRepository,
} from '../../runtime/mobile-inbound.repository';

const MIN_VIDEO_BYTES = 12;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_NOTE_LENGTH = 1000;
const UPLOAD_URL_BASE = 'https://uploads.orca.local/';
const UPLOAD_URL_EXPIRES_SECONDS = 900;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const ALLOWED_VIDEO_CONTENT_TYPES: ReadonlySet<
  PresignMobileVideoDto['contentType']
> = new Set(['video/mp4', 'video/webm']);

/**
 * C04 — video bằng chứng gắn ở cấp phiên nhận hàng (`receivingRecordId = null`).
 *
 * Video chỉ được presign khi C03 đã mở phiên `RECEIVING`; người quay video là
 * người duy nhất được xác nhận upload. Idempotency theo `operationKey` trả lại
 * đúng object đã presign thay vì tạo bằng chứng thứ hai.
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
export class VideoEvidenceService {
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

  async presign(
    actor: MobileActorPrincipal,
    warehouseId: string,
    asnId: string,
    input: PresignMobileVideoDto,
  ): Promise<PresignMobileVideoResponseDto> {
    assertWarehouseStaffScope(actor, warehouseId);

    return this.repository.runInTransaction(async (repository) => {
      const { asn, receipt } = await this.loadReceivingContext(
        repository,
        warehouseId,
        asnId,
      );

      assertUuidV4(input.operationKey, 'operationKey');
      this.assertPresignPayload(input);

      if (
        input.expectedRound !== undefined &&
        input.expectedRound !== receipt.receivingRound
      ) {
        throw new MobileInboundDomainError(
          409,
          'INBOUND.RECEIPT_STATE_INVALID',
          'Vòng nhận hàng đã thay đổi, vui lòng tải lại phiên kiểm hàng.',
          {
            expectedRound: input.expectedRound,
            actualRound: receipt.receivingRound,
          },
        );
      }

      const note = this.normalizeNote(input.note);
      const replayedEvidence = await repository.findEvidenceByOperationKey(
        input.operationKey,
      );

      if (replayedEvidence) {
        const isSameRequest =
          replayedEvidence.receiptId === receipt.id &&
          replayedEvidence.warehouseId === warehouseId &&
          replayedEvidence.contentType === input.contentType &&
          replayedEvidence.fileSizeBytes === input.fileSizeBytes &&
          replayedEvidence.sha256 === input.sha256 &&
          replayedEvidence.note === note;

        if (!isSameRequest) {
          throw new MobileInboundDomainError(
            409,
            'INBOUND.IDEMPOTENCY_CONFLICT',
            'operationKey đã được dùng cho một video bằng chứng khác.',
            { operationKey: input.operationKey },
          );
        }

        return this.toPresignResponse(replayedEvidence);
      }

      const evidenceId = newDocumentId();
      const extension = input.contentType === 'video/mp4' ? 'mp4' : 'webm';
      const objectKey = `evidence/${asn.tenantId}/${receipt.id}/${evidenceId}.${extension}`;
      const evidence: ReceiptEvidenceDoc = {
        id: evidenceId,
        tenantId: asn.tenantId,
        warehouseId,
        receiptId: receipt.id,
        receivingRecordId: null,
        uploadedByPlatformUserId: actor.platformUserId,
        operationKey: input.operationKey,
        objectKey,
        contentType: input.contentType,
        fileSizeBytes: input.fileSizeBytes,
        sha256: input.sha256,
        note,
        receivingRound: receipt.receivingRound,
        createdAt: this.clock.nowIso(),
        verifiedAt: null,
        deletedAt: null,
      };
      await repository.insertEvidence(evidence);

      return this.toPresignResponse(evidence);
    });
  }

  async confirm(
    actor: MobileActorPrincipal,
    warehouseId: string,
    asnId: string,
    evidenceId: string,
  ): Promise<ConfirmMobileVideoResponseDto> {
    assertWarehouseStaffScope(actor, warehouseId);

    return this.repository.runInTransaction(async (repository) => {
      const { receipt } = await this.loadReceivingContext(
        repository,
        warehouseId,
        asnId,
      );

      assertUuidV4(evidenceId, 'evidenceId');
      const evidence = await repository.findEvidenceForReceipt(
        receipt.id,
        evidenceId,
      );
      if (!evidence) {
        throw new MobileInboundDomainError(
          404,
          'INBOUND.VIDEO_EVIDENCE_NOT_FOUND',
          'Không tìm thấy video bằng chứng cho phiên nhận hàng này.',
          { evidenceId, receiptId: receipt.id },
        );
      }

      if (evidence.uploadedByPlatformUserId !== actor.platformUserId) {
        throw new MobileInboundDomainError(
          403,
          'INBOUND.EVIDENCE_UPLOADER_MISMATCH',
          'Chỉ người quay video mới được xác nhận video bằng chứng.',
          { evidenceId },
        );
      }

      if (evidence.verifiedAt !== null) {
        return this.toConfirmResponse(evidence, evidence.verifiedAt);
      }

      const verifiedAt = this.clock.nowIso();
      const verified = await repository.updateEvidence(
        evidence.id,
        (current) => ({ ...current, verifiedAt }),
      );

      return this.toConfirmResponse(verified, verifiedAt);
    });
  }

  async list(
    actor: MobileActorPrincipal,
    warehouseId: string,
    asnId: string,
  ): Promise<readonly MobileVideoEvidenceSummaryDto[]> {
    assertWarehouseStaffScope(actor, warehouseId);

    const { receipt } = await this.loadReceivingContext(
      this.repository,
      warehouseId,
      asnId,
    );
    const evidence = await this.repository.listEvidenceForReceipt(receipt.id);
    return evidence.map((document) => this.toSummary(document));
  }

  private async loadReceivingContext(
    repository: MobileInboundRepository,
    warehouseId: string,
    asnId: string,
  ): Promise<{
    readonly asn: InboundShipmentDoc;
    readonly receipt: InboundReceiptDoc;
  }> {
    const asn = await repository.findShipmentById(warehouseId, asnId);
    if (!asn) {
      throw new MobileInboundDomainError(
        404,
        'INBOUND.ASN_NOT_FOUND',
        'Không tìm thấy phiếu gửi hàng',
        { asnId, warehouseId },
      );
    }

    const latestReceipt = await repository.findReceivingReceipt(asn.id);
    if (!latestReceipt) {
      throw new MobileInboundDomainError(
        409,
        'INBOUND.RECEIPT_NOT_STARTED',
        'Chưa bắt đầu phiên kiểm hàng cho phiếu gửi hàng này.',
        { asnId, warehouseId },
      );
    }

    return { asn, receipt: latestReceipt };
  }

  private assertPresignPayload(input: PresignMobileVideoDto): void {
    if (!ALLOWED_VIDEO_CONTENT_TYPES.has(input.contentType)) {
      throw this.invalidInput(
        "contentType phải là 'video/mp4' hoặc 'video/webm'.",
      );
    }
    if (
      !Number.isInteger(input.fileSizeBytes) ||
      input.fileSizeBytes < MIN_VIDEO_BYTES ||
      input.fileSizeBytes > MAX_VIDEO_BYTES
    ) {
      throw this.invalidInput(
        `fileSizeBytes phải là số nguyên từ ${MIN_VIDEO_BYTES} byte đến ${MAX_VIDEO_BYTES} byte (50MB).`,
      );
    }
    if (!SHA256_PATTERN.test(input.sha256)) {
      throw this.invalidInput(
        'sha256 phải là 64 ký tự hexadecimal chữ thường.',
      );
    }
  }

  private normalizeNote(note: string | undefined): string {
    if (note === undefined) {
      return '';
    }
    if (typeof note !== 'string') {
      throw this.invalidInput('note phải là chuỗi.');
    }

    const trimmedNote = note.trim();
    if (trimmedNote.length > MAX_NOTE_LENGTH) {
      throw this.invalidInput(
        `note không được vượt quá ${MAX_NOTE_LENGTH} ký tự.`,
      );
    }
    return trimmedNote;
  }

  private invalidInput(message: string): MobileInboundDomainError {
    return new MobileInboundDomainError(
      400,
      'INBOUND.MOBILE_INVALID_INPUT',
      message,
    );
  }

  private toPresignResponse(
    evidence: ReceiptEvidenceDoc,
  ): PresignMobileVideoResponseDto {
    return {
      evidenceId: evidence.id,
      uploadUrl: `${UPLOAD_URL_BASE}${evidence.objectKey}?expires=${UPLOAD_URL_EXPIRES_SECONDS}`,
      method: 'PUT',
      expiresInSeconds: UPLOAD_URL_EXPIRES_SECONDS,
      objectKey: evidence.objectKey,
      headers: { 'Content-Type': evidence.contentType },
    };
  }

  private toConfirmResponse(
    evidence: ReceiptEvidenceDoc,
    verifiedAt: string,
  ): ConfirmMobileVideoResponseDto {
    return {
      evidenceId: evidence.id,
      receiptId: evidence.receiptId,
      contentType: evidence.contentType,
      fileSizeBytes: evidence.fileSizeBytes,
      sha256: evidence.sha256,
      verifiedAt,
    };
  }

  private toSummary(
    evidence: ReceiptEvidenceDoc,
  ): MobileVideoEvidenceSummaryDto {
    return {
      evidenceId: evidence.id,
      receiptId: evidence.receiptId,
      contentType: evidence.contentType,
      fileSizeBytes: evidence.fileSizeBytes,
      sha256: evidence.sha256,
      receivingRound: evidence.receivingRound,
      createdAt: evidence.createdAt,
      verifiedAt: evidence.verifiedAt,
      objectKey: evidence.objectKey,
    };
  }
}

/**
 * DTO đọc danh sách video bằng chứng của phiên nhận hàng. Không trả raw
 * `ReceiptEvidenceDoc` để không lộ các field nội bộ như uploader/operationKey.
 */
export interface MobileVideoEvidenceSummaryDto {
  readonly evidenceId: string;
  readonly receiptId: string;
  readonly contentType: ReceiptEvidenceDoc['contentType'];
  readonly fileSizeBytes: number;
  readonly sha256: string;
  readonly receivingRound: number;
  readonly createdAt: string;
  readonly verifiedAt: string | null;
  readonly objectKey: string;
}
