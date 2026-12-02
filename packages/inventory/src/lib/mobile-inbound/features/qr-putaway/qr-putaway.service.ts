import { Inject, Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import {
  CONTENT_PERSISTENCE_TOKEN,
  MOBILE_CLOCK_TOKEN,
  MobileInboundDomainError,
  assertRevision,
  assertUuidV4,
  assertWarehouseStaffScope,
  newDocumentId,
  revisionedFields,
  type BinLocationDoc,
  type ConfirmMobilePutawayDto,
  type ContentPersistence,
  type InboundReceiptDoc,
  type InboundShipmentDoc,
  type InventoryStockDoc,
  type InventoryTransactionDoc,
  type MobileActorPrincipal,
  type MobileBinLookupResponseDto,
  type MobileClockPort,
  type MobileInspectionOutcome,
  type MobilePutawayCompletionDto,
  type MobilePutawayLineEffectDto,
  type PutawayTaskDoc,
  type ReceivingRecordDoc,
} from '../../shared';
import {
  MOBILE_INBOUND_REPOSITORY,
  ContentPersistenceMobileInboundRepository,
  type MobileInboundRepository,
} from '../../runtime/mobile-inbound.repository';

const READY_FOR_PUTAWAY_STATUSES: ReadonlySet<InboundReceiptDoc['status']> =
  new Set(['COUNTED', 'AWAITING_SELLER_CONFIRMATION']);

type PutawayStockState = 'SELLABLE' | 'QUARANTINE';

interface PutawayLinePlan {
  readonly record: ReceivingRecordDoc;
  readonly qty: number;
  readonly stockState: PutawayStockState;
  readonly unitWeightG: number;
  readonly unitVolumeM3: Prisma.Decimal;
}

interface CapacityTotals {
  readonly totalWeightG: Prisma.Decimal;
  readonly totalVolumeM3: Prisma.Decimal;
}

function invalidInput(message: string): MobileInboundDomainError {
  return new MobileInboundDomainError(
    400,
    'INBOUND.MOBILE_INVALID_INPUT',
    message,
  );
}

function receiptStateInvalid(
  message: string,
  details?: Record<string, unknown>,
): MobileInboundDomainError {
  return new MobileInboundDomainError(
    409,
    'INBOUND.RECEIPT_STATE_INVALID',
    message,
    details,
  );
}

function binNotFound(
  scannedCode: string,
  warehouseId: string,
): MobileInboundDomainError {
  return new MobileInboundDomainError(
    404,
    'INBOUND.BIN_NOT_FOUND',
    'Không tìm thấy vị trí kệ kho',
    { scannedCode, warehouseId },
  );
}

function idempotencyConflict(operationKey: string): MobileInboundDomainError {
  return new MobileInboundDomainError(
    409,
    'INBOUND.IDEMPOTENCY_CONFLICT',
    'operationKey đã được dùng cho một phiếu nhận hàng khác.',
    { operationKey },
  );
}

function compareText(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

/**
 * C06 — quét QR vị trí kệ và xác nhận cất hàng trực tiếp.
 *
 * Bất biến: nhân viên kho xác nhận là bước cuối, không có cổng phê duyệt của
 * quản lý. Hàng sai lệch vẫn được cất thật vào kệ nhưng tồn kho ở trạng thái
 * QUARANTINE và phiếu nhận/ASN giữ trạng thái chờ người bán xác nhận.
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
export class QrPutawayService {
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

  async lookupBin(
    actor: MobileActorPrincipal,
    warehouseId: string,
    scannedCode: string,
  ): Promise<MobileBinLookupResponseDto> {
    assertWarehouseStaffScope(actor, warehouseId);

    const trimmedCode = scannedCode.trim();
    if (trimmedCode.length === 0) {
      throw invalidInput('Mã vị trí kệ kho không được để trống.');
    }

    const bin = await this.repository.findBinByCode(warehouseId, trimmedCode);
    if (!bin) {
      throw binNotFound(trimmedCode, warehouseId);
    }

    return this.toBinLookupResponse(bin);
  }

  async confirmPutaway(
    actor: MobileActorPrincipal,
    warehouseId: string,
    asnId: string,
    input: ConfirmMobilePutawayDto,
  ): Promise<MobilePutawayCompletionDto> {
    assertWarehouseStaffScope(actor, warehouseId);
    assertUuidV4(input.operationKey, 'operationKey');

    const asn = await this.repository.findShipmentById(warehouseId, asnId);
    if (!asn) {
      throw new MobileInboundDomainError(
        404,
        'INBOUND.ASN_NOT_FOUND',
        'Không tìm thấy phiếu gửi hàng',
        { asnId, warehouseId },
      );
    }
    const receipt = await this.repository.findLatestReceipt(asn.id);
    if (!receipt) {
      throw receiptStateInvalid(
        'Phiếu gửi hàng chưa có phiếu nhận hàng để cất.',
        { asnId, warehouseId },
      );
    }

    // Idempotency phải được kiểm tra trước version: lần retry của client vẫn
    // gửi expectedReceiptVersion cũ trong khi lần đầu đã tăng version phiếu.
    const replayed = await this.reconstructReplay(
      this.repository,
      warehouseId,
      asn,
      receipt,
      input.operationKey,
    );
    if (replayed) {
      return replayed;
    }

    assertRevision(receipt.version, input.expectedReceiptVersion);
    this.assertReceiptReady(receipt);

    const alreadyPutaway = await this.repository.findPutawayTasksByReceipt(
      receipt.id,
    );
    if (alreadyPutaway.length > 0) {
      throw new MobileInboundDomainError(
        409,
        'INBOUND.PUTAWAY_ALREADY_COMPLETED',
        'Phiếu nhận hàng đã được cất hàng trước đó.',
        { receiptId: receipt.id },
      );
    }

    const records = await this.repository.findReceivingRecordsByReceipt(
      receipt.id,
    );
    if (records.length === 0) {
      throw new MobileInboundDomainError(
        409,
        'INBOUND.COUNT_REQUIRED',
        'Chưa có kết quả kiểm đếm để cất hàng.',
        { receiptId: receipt.id },
      );
    }
    if (records.some((record) => record.qcState === 'PENDING')) {
      throw receiptStateInvalid(
        'Kết quả kiểm đếm vẫn đang chờ duyệt chất lượng nên chưa thể cất hàng.',
        { receiptId: receipt.id },
      );
    }

    const discrepancies = await this.repository.findDiscrepanciesByReceipt(
      receipt.id,
    );
    const hasOpenDiscrepancy = discrepancies.some(
      (discrepancy) =>
        discrepancy.status === 'AWAITING_SELLER_CONFIRMATION' ||
        discrepancy.status === 'OPEN',
    );
    const outcome: MobileInspectionOutcome =
      hasOpenDiscrepancy ||
      records.some((record) => record.qcState === 'QUARANTINED_DISCREPANCY')
        ? 'DISCREPANCY'
        : 'MATCHED';

    const bin = await this.repository.findBinByCode(
      warehouseId,
      input.scannedBinCode.trim(),
    );
    if (!bin) {
      throw binNotFound(input.scannedBinCode.trim(), warehouseId);
    }

    const plans = await this.buildLinePlans(this.repository, records);
    const now = this.clock.nowIso();

    return this.repository.runInTransaction(async (repository) => {
      await repository.updateBin(bin.id, (current) => {
        const totals = this.assertCapacity(current, plans);
        return {
          ...current,
          availableWeightG: new Prisma.Decimal(current.availableWeightG)
            .minus(totals.totalWeightG)
            .toNumber(),
          availableVolumeM3: new Prisma.Decimal(current.availableVolumeM3)
            .minus(totals.totalVolumeM3)
            .toFixed(6),
        };
      });

      const effects: MobilePutawayLineEffectDto[] = [];
      for (const plan of plans) {
        const stock: InventoryStockDoc = {
          id: newDocumentId(),
          tenantId: receipt.tenantId,
          warehouseId,
          binId: bin.id,
          lotId: plan.record.lotId,
          stockState: plan.stockState,
          onHandQty: plan.qty,
          reservedQty: 0,
          version: 1,
          updatedAt: now,
        };
        const storedStock = await repository.insertStock(stock);
        const resultingStockState =
          storedStock.stockState === 'SELLABLE' ? 'SELLABLE' : 'QUARANTINE';

        const task: PutawayTaskDoc = {
          id: newDocumentId(),
          tenantId: receipt.tenantId,
          warehouseId,
          receivingRecordId: plan.record.id,
          lotId: plan.record.lotId,
          fromBinId: null,
          toBinId: bin.id,
          toBinCode: bin.code,
          qty: plan.qty,
          confirmedQty: plan.qty,
          status: 'COMPLETED',
          resultingStockState,
          putawayByPlatformUserId: actor.platformUserId,
          putawayAt: now,
          operationKey: input.operationKey,
          version: 1,
        };
        await repository.insertPutawayTask(task);

        const transaction: InventoryTransactionDoc = {
          id: newDocumentId(),
          tenantId: receipt.tenantId,
          warehouseId,
          stockId: storedStock.id,
          binId: bin.id,
          lotId: plan.record.lotId,
          type: 'PUTAWAY',
          onHandDelta: plan.qty,
          refType: 'putaway_task',
          refId: task.id,
          actorPlatformUserId: actor.platformUserId,
          operationKey: input.operationKey,
          createdAt: now,
        };
        await repository.insertInventoryTransaction(transaction);

        effects.push({
          receivingRecordId: plan.record.id,
          putawayTaskId: task.id,
          stockId: storedStock.id,
          lotId: plan.record.lotId,
          lotCode: plan.record.lotCode,
          toBinId: bin.id,
          toBinCode: bin.code,
          putawayQty: plan.qty,
          stockState: resultingStockState,
        });
      }

      const updatedReceipt = await repository.updateReceipt(
        receipt.id,
        (current) => ({
          ...current,
          status:
            outcome === 'MATCHED'
              ? 'COMPLETED'
              : 'AWAITING_SELLER_CONFIRMATION',
          completedAt: outcome === 'MATCHED' ? now : current.completedAt,
          ...revisionedFields(current.version, now),
        }),
      );

      const updatedAsn = await repository.updateShipment(asn.id, (current) => ({
        ...current,
        status: outcome === 'MATCHED' ? 'COMPLETED' : 'DISCREPANCY_PENDING',
        ...revisionedFields(current.version, now),
      }));

      return {
        asnId: updatedAsn.id,
        asnCode: updatedAsn.asnCode,
        receiptId: updatedReceipt.id,
        receiptVersion: updatedReceipt.version,
        receiptStatus: updatedReceipt.status,
        asnStatus: updatedAsn.status,
        binId: bin.id,
        binCode: bin.code,
        putawayByUserId: actor.platformUserId,
        putawayAt: now,
        sellerNotificationQueued: outcome === 'DISCREPANCY',
        effects,
      };
    });
  }

  private async buildLinePlans(
    repository: MobileInboundRepository,
    records: readonly ReceivingRecordDoc[],
  ): Promise<readonly PutawayLinePlan[]> {
    const plans: PutawayLinePlan[] = [];
    for (const record of records) {
      const line = await repository.findLineById(record.inboundLineId);
      if (!line) {
        throw receiptStateInvalid(
          'Không tìm thấy dòng hàng tương ứng của phiếu nhận.',
          { receiptId: record.receiptId, inboundLineId: record.inboundLineId },
        );
      }
      plans.push({
        record,
        qty: record.acceptedQty + record.quarantinedQty,
        stockState: record.qcState === 'APPROVED' ? 'SELLABLE' : 'QUARANTINE',
        unitWeightG: line.unitWeightG,
        unitVolumeM3: new Prisma.Decimal(line.unitVolumeM3),
      });
    }

    return plans.sort((left, right) => {
      const byLot = compareText(left.record.lotCode, right.record.lotCode);
      return byLot !== 0 ? byLot : compareText(left.record.id, right.record.id);
    });
  }

  private assertCapacity(
    bin: BinLocationDoc,
    plans: readonly PutawayLinePlan[],
  ): CapacityTotals {
    let totalWeightG = new Prisma.Decimal(0);
    let totalVolumeM3 = new Prisma.Decimal(0);
    for (const plan of plans) {
      totalWeightG = totalWeightG.plus(
        new Prisma.Decimal(plan.unitWeightG).mul(plan.qty),
      );
      totalVolumeM3 = totalVolumeM3.plus(plan.unitVolumeM3.mul(plan.qty));
    }

    const availableVolumeM3 = new Prisma.Decimal(bin.availableVolumeM3);
    if (
      totalWeightG.gt(bin.availableWeightG) ||
      totalVolumeM3.gt(availableVolumeM3)
    ) {
      throw new MobileInboundDomainError(
        422,
        'INBOUND.BIN_CAPACITY_EXCEEDED',
        'Vị trí kệ kho không đủ sức chứa cho lô hàng này.',
        {
          requestedWeightG: totalWeightG.toNumber(),
          requestedVolumeM3: totalVolumeM3.toFixed(6),
          availableWeightG: bin.availableWeightG,
          availableVolumeM3: availableVolumeM3.toFixed(6),
          shortWeightG: Prisma.Decimal.max(
            0,
            totalWeightG.minus(bin.availableWeightG),
          ).toNumber(),
          shortVolumeM3: Prisma.Decimal.max(
            0,
            totalVolumeM3.minus(availableVolumeM3),
          ).toFixed(6),
        },
      );
    }

    return { totalWeightG, totalVolumeM3 };
  }

  private assertReceiptReady(receipt: InboundReceiptDoc): void {
    if (receipt.status === 'COMPLETED') {
      throw new MobileInboundDomainError(
        409,
        'INBOUND.PUTAWAY_ALREADY_COMPLETED',
        'Phiếu nhận hàng đã hoàn tất cất hàng.',
        { receiptId: receipt.id },
      );
    }
    if (!READY_FOR_PUTAWAY_STATUSES.has(receipt.status)) {
      throw receiptStateInvalid('Phiếu nhận hàng chưa sẵn sàng để cất hàng.', {
        receiptId: receipt.id,
        status: receipt.status,
      });
    }
  }

  private async reconstructReplay(
    repository: MobileInboundRepository,
    warehouseId: string,
    asn: InboundShipmentDoc,
    receipt: InboundReceiptDoc,
    operationKey: string,
  ): Promise<MobilePutawayCompletionDto | null> {
    const tasks = await repository.findPutawayTasksByOperationKey(operationKey);
    if (tasks.length === 0) {
      return null;
    }

    const records = await this.repository.findReceivingRecordsByReceipt(
      receipt.id,
    );
    const recordsById = new Map<string, ReceivingRecordDoc>(
      records.map((record) => [record.id, record]),
    );
    const belongsToReceipt = tasks.every(
      (task) =>
        task.warehouseId === warehouseId &&
        recordsById.has(task.receivingRecordId),
    );
    if (!belongsToReceipt) {
      throw idempotencyConflict(operationKey);
    }

    const firstBinId = tasks[0]?.toBinId;
    if (!firstBinId) {
      throw receiptStateInvalid(
        'Không thể tái tạo kết quả cất hàng đã ghi nhận.',
        { operationKey },
      );
    }
    const stocks = await repository.findStocksByBinAndLots(
      warehouseId,
      firstBinId,
      tasks.map((task) => task.lotId),
    );

    const sortedTasks = [...tasks].sort((left, right) => {
      const leftLot = recordsById.get(left.receivingRecordId)?.lotCode ?? '';
      const rightLot = recordsById.get(right.receivingRecordId)?.lotCode ?? '';
      const byLot = compareText(leftLot, rightLot);
      return byLot !== 0
        ? byLot
        : compareText(left.receivingRecordId, right.receivingRecordId);
    });

    const effects: MobilePutawayLineEffectDto[] = [];
    for (const task of sortedTasks) {
      const record = recordsById.get(task.receivingRecordId);
      if (!record) {
        throw idempotencyConflict(operationKey);
      }
      const stock = this.findStockForTask(stocks, task);
      if (!stock) {
        throw receiptStateInvalid(
          'Không thể tái tạo kết quả cất hàng đã ghi nhận.',
          { putawayTaskId: task.id },
        );
      }
      effects.push({
        receivingRecordId: record.id,
        putawayTaskId: task.id,
        stockId: stock.id,
        lotId: task.lotId,
        lotCode: record.lotCode,
        toBinId: task.toBinId,
        toBinCode: task.toBinCode,
        putawayQty: task.confirmedQty,
        stockState: task.resultingStockState,
      });
    }

    const firstTask = sortedTasks[0];
    if (!firstTask) {
      throw receiptStateInvalid(
        'Không thể tái tạo kết quả cất hàng đã ghi nhận.',
        { operationKey },
      );
    }

    return {
      asnId: asn.id,
      asnCode: asn.asnCode,
      receiptId: receipt.id,
      receiptVersion: receipt.version,
      receiptStatus: receipt.status,
      asnStatus: asn.status,
      binId: firstTask.toBinId,
      binCode: firstTask.toBinCode,
      putawayByUserId: firstTask.putawayByPlatformUserId,
      putawayAt: firstTask.putawayAt,
      sellerNotificationQueued: sortedTasks.some(
        (task) => task.resultingStockState === 'QUARANTINE',
      ),
      effects,
    };
  }

  private findStockForTask(
    stocks: readonly InventoryStockDoc[],
    task: PutawayTaskDoc,
  ): InventoryStockDoc | null {
    const candidates = stocks.filter(
      (stock) =>
        stock.binId === task.toBinId &&
        stock.lotId === task.lotId &&
        stock.stockState === task.resultingStockState,
    );
    return (
      candidates.find((stock) => stock.onHandQty === task.qty) ??
      candidates[0] ??
      null
    );
  }

  private toBinLookupResponse(bin: BinLocationDoc): MobileBinLookupResponseDto {
    return {
      binId: bin.id,
      binCode: bin.code,
      barcode: bin.barcode,
      warehouseId: bin.warehouseId,
      zoneId: bin.zoneId,
      zoneCode: bin.zoneCode,
      zoneType: bin.zoneType,
      availableWeightG: bin.availableWeightG,
      availableVolumeM3: bin.availableVolumeM3,
    };
  }
}
