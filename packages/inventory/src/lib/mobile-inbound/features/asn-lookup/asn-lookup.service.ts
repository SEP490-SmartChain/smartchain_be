import { Inject, Injectable, Optional } from '@nestjs/common';

import {
  CONTENT_PERSISTENCE_TOKEN,
  MOBILE_CLOCK_TOKEN,
  MobileInboundDomainError,
  assertRevision,
  assertUuidV4,
  assertWarehouseStaffScope,
  createdFields,
  newDocumentId,
  revisionedFields,
  type ContentPersistence,
  type InboundLineDoc,
  type InboundReceiptDoc,
  type InboundShipmentDoc,
  type MobileActorPrincipal,
  type MobileAsnLineDto,
  type MobileAsnLookupResponseDto,
  type MobileClockPort,
  type MobileInspectionSessionDto,
  type StartMobileInspectionDto,
} from '../../shared';
import {
  MOBILE_INBOUND_REPOSITORY,
  ContentPersistenceMobileInboundRepository,
  type MobileInboundRepository,
} from '../../runtime/mobile-inbound.repository';

const NON_RECEIVABLE_STATUSES: ReadonlySet<InboundShipmentDoc['status']> =
  new Set(['DRAFT', 'CANCELLED', 'COMPLETED', 'DISCREPANCY_PENDING']);

function invalidInput(message: string): MobileInboundDomainError {
  return new MobileInboundDomainError(
    400,
    'INBOUND.MOBILE_INVALID_INPUT',
    message,
  );
}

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

/**
 * C03 — tra cứu phiếu gửi hàng người bán đã khai báo và mở phiên kiểm hàng.
 *
 * Bất biến: tra cứu không bao giờ tạo phiếu nhận hàng mới. Phiếu nhận chỉ được
 * tạo bởi `startInspection` sau khi nhân viên xác nhận đã tìm thấy đúng ASN.
 */
@Injectable()
export class AsnLookupService {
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

  async lookupByCode(
    actor: MobileActorPrincipal,
    warehouseId: string,
    code: string,
  ): Promise<MobileAsnLookupResponseDto> {
    assertWarehouseStaffScope(actor, warehouseId);

    const trimmedCode = code.trim();
    if (trimmedCode.length === 0) {
      throw invalidInput('Mã phiếu gửi hàng không được để trống.');
    }

    const shipment = await this.repository.findShipmentByCode(
      warehouseId,
      trimmedCode,
    );
    if (!shipment) {
      throw new MobileInboundDomainError(
        404,
        'INBOUND.ASN_NOT_FOUND',
        'Không tìm thấy phiếu gửi hàng',
        { code: trimmedCode, warehouseId },
      );
    }

    const [lines, receipt] = await Promise.all([
      this.repository.findLinesByShipment(shipment.id),
      this.repository.findLatestReceipt(shipment.id),
    ]);

    return this.toLookupResponse(shipment, lines, receipt);
  }

  async startInspection(
    actor: MobileActorPrincipal,
    warehouseId: string,
    asnId: string,
    input: StartMobileInspectionDto,
  ): Promise<MobileInspectionSessionDto> {
    assertWarehouseStaffScope(actor, warehouseId);
    assertUuidV4(input.operationKey, 'operationKey');
    if (!Number.isInteger(input.expectedAsnVersion)) {
      throw invalidInput('expectedAsnVersion phải là số nguyên.');
    }

    return this.repository.runInTransaction(async (repository) => {
      const replayedReceipt = await repository.findReceiptByOperationKey(
        input.operationKey,
      );

      if (replayedReceipt) {
        if (
          replayedReceipt.warehouseId !== warehouseId ||
          replayedReceipt.inboundShipmentId !== asnId
        ) {
          throw new MobileInboundDomainError(
            409,
            'INBOUND.IDEMPOTENCY_CONFLICT',
            'operationKey đã được dùng cho một phiên nhận hàng khác.',
            { operationKey: input.operationKey },
          );
        }

        const replayedAsn = await repository.findShipmentById(
          warehouseId,
          asnId,
        );
        if (!replayedAsn) {
          throw new MobileInboundDomainError(
            404,
            'INBOUND.ASN_NOT_FOUND',
            'Không tìm thấy phiếu gửi hàng',
            { asnId, warehouseId },
          );
        }

        return this.toSession(
          replayedAsn,
          replayedReceipt,
          await repository.findLinesByShipment(replayedAsn.id),
        );
      }

      const asn = await repository.findShipmentById(warehouseId, asnId);
      if (!asn) {
        throw new MobileInboundDomainError(
          404,
          'INBOUND.ASN_NOT_FOUND',
          'Không tìm thấy phiếu gửi hàng',
          { asnId, warehouseId },
        );
      }

      if (NON_RECEIVABLE_STATUSES.has(asn.status)) {
        throw new MobileInboundDomainError(
          409,
          'INBOUND.ASN_NOT_RECEIVABLE',
          `Phiếu gửi hàng đang ở trạng thái ${asn.status} nên không thể bắt đầu kiểm hàng.`,
          { asnId, status: asn.status },
        );
      }

      const activeReceipt = await repository.findReceivingReceipt(asn.id);
      if (activeReceipt) {
        return this.toSession(
          asn,
          activeReceipt,
          await repository.findLinesByShipment(asn.id),
        );
      }

      assertRevision(asn.version, input.expectedAsnVersion);

      const now = this.clock.nowIso();
      const updatedAsn = await repository.updateShipment(asn.id, (current) => ({
        ...current,
        status: 'RECEIVING',
        arrivedAt: current.arrivedAt ?? now,
        ...revisionedFields(current.version, now),
      }));

      const receipts = await repository.findReceiptsByShipment(asn.id);
      const receivingRound =
        receipts.reduce(
          (highest, receipt) => Math.max(highest, receipt.receivingRound),
          0,
        ) + 1;

      const receipt: InboundReceiptDoc = {
        id: newDocumentId(),
        tenantId: updatedAsn.tenantId,
        warehouseId,
        inboundShipmentId: updatedAsn.id,
        receivedByPlatformUserId: actor.platformUserId,
        operationKey: input.operationKey,
        status: 'RECEIVING',
        receivingRound,
        startedAt: now,
        completedAt: null,
        ...createdFields(now),
      };
      await repository.insertReceipt(receipt);

      const lines = await repository.findLinesByShipment(updatedAsn.id);
      return this.toSession(updatedAsn, receipt, lines);
    });
  }

  private toLookupResponse(
    shipment: InboundShipmentDoc,
    lines: readonly InboundLineDoc[],
    receipt: InboundReceiptDoc | null,
  ): MobileAsnLookupResponseDto {
    const openReceipt =
      receipt && receipt.status !== 'COMPLETED' ? receipt : null;
    return {
      asnId: shipment.id,
      asnCode: shipment.asnCode,
      externalReference: shipment.externalReference,
      sellerName: shipment.sellerName,
      warehouseId: shipment.warehouseId,
      status: shipment.status,
      cartonCount: shipment.cartonCount,
      asnVersion: shipment.version,
      receiptId: openReceipt?.id ?? null,
      receiptVersion: openReceipt?.version ?? null,
      lines: lines.map((line) => this.toLineDto(line)),
    };
  }

  private toSession(
    shipment: InboundShipmentDoc,
    receipt: InboundReceiptDoc,
    lines: readonly InboundLineDoc[],
  ): MobileInspectionSessionDto {
    return {
      asnId: shipment.id,
      asnCode: shipment.asnCode,
      sellerName: shipment.sellerName,
      receiptId: receipt.id,
      receiptVersion: receipt.version,
      receivingRound: receipt.receivingRound,
      status: receipt.status,
      startedAt: receipt.startedAt,
      lines: lines.map((line) => this.toLineDto(line)),
    };
  }

  private toLineDto(line: InboundLineDoc): MobileAsnLineDto {
    return {
      inboundLineId: line.id,
      lineNo: line.lineNo,
      productId: line.productId,
      sku: line.sku,
      productName: line.productName,
      declaredQty: line.declaredQty,
      declaredLotCode: line.declaredLotCode,
      declaredExpiryOn: line.declaredExpiryOn,
    };
  }
}
