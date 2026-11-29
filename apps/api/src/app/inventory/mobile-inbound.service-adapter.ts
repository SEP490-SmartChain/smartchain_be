import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { InboundShipmentStatus, Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@orca/iam';
import { ApplicationError } from '@orca/shared';
import {
  AsnArrivalService,
  AsnService,
  PutawayBinOverrideService,
  PutawayConfirmationService,
  PutawayPlanningQueue,
  ReceiptCountService,
  ReceiptDiscrepancyService,
  ReceiptEvidenceService,
  ReceiptInspectionService,
  ReceiptReviewService,
  ReceiptStockService,
  type AsnSummary,
  type ConfirmMobilePutawayDto,
  type ConfirmMobileVideoResponseDto,
  type MobileAsnLineDto,
  type MobileAsnLookupResponseDto,
  type MobileBinLookupResponseDto,
  type MobileCountSubmissionResultDto,
  type MobileInspectionSessionDto,
  type MobilePutawayCompletionDto,
  type MobilePutawayLineEffectDto,
  type MobilePutawayPreparationDto,
  type MobilePutawayPreparationReason,
  type MobileVideoEvidenceSummaryDto,
  type PresignMobileVideoDto,
  type PresignMobileVideoResponseDto,
  type SubmitMobileCountDto,
} from '@orca/inventory';

type DatabaseContext = ReturnType<typeof orcaDatabaseContext>;
type CountWorkspace = Awaited<ReturnType<ReceiptCountService['get']>>;
type WorkspaceLine = CountWorkspace['lines'][number];
type WorkspaceCount = NonNullable<WorkspaceLine['count']>;
type WorkspaceLot = WorkspaceCount['lots'][number];
type StockView = Awaited<ReturnType<ReceiptStockService['get']>>;
type StockBin = StockView['bins'][number];

const TASK_STATE_SELECT = {
  id: true,
  status: true,
  qty: true,
  receivingRecordId: true,
  assignedToPlatformUserId: true,
} satisfies Prisma.PutawayTaskSelect;
type TaskState = Prisma.PutawayTaskGetPayload<{
  select: typeof TASK_STATE_SELECT;
}>;

const TASK_SELECT = {
  id: true,
  version: true,
  status: true,
  qty: true,
  confirmedQty: true,
  lotId: true,
  fromBinId: true,
  toBinId: true,
  receivingRecordId: true,
  assignedToPlatformUserId: true,
  updatedAt: true,
  orcaFromBin: { select: { code: true, barcode: true } },
  orcaToBin: { select: { code: true, barcode: true } },
  actions: {
    where: { kind: 'CONFIRM' },
    select: { qty: true, destinationBin: { select: { id: true, code: true } } },
    orderBy: { expectedVersion: 'asc' },
  },
  orcaLot: {
    select: {
      lotCode: true,
      orcaProduct: { select: { sku: true } },
    },
  },
} satisfies Prisma.PutawayTaskSelect;
type TaskRow = Prisma.PutawayTaskGetPayload<{ select: typeof TASK_SELECT }>;

function invalid(message: string): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'INBOUND.MOBILE_INVALID_INPUT',
    message,
  });
}

function conflict(code: string, message: string): ApplicationError {
  return new ApplicationError({
    category: 'CONFLICT',
    code,
    message,
  });
}

function businessRule(code: string, message: string): ApplicationError {
  return new ApplicationError({
    category: 'BUSINESS_RULE',
    code,
    message,
  });
}

function asnNotFound(): ApplicationError {
  return new ApplicationError({
    category: 'NOT_FOUND',
    code: 'INBOUND.ASN_NOT_FOUND',
    message: 'Không tìm thấy phiếu gửi hàng',
    messageKey: 'inbound.asnNotFound',
  });
}

/** Deterministic UUIDv4-shaped key so retries replay the same per-line operation. */
function operationKeyFor(requestKey: string, step: string): string {
  const hex = createHash('sha1')
    .update(`mobile-inbound:${requestKey}:${step}`)
    .digest('hex');
  const chars = hex.slice(0, 32).split('');
  chars[12] = '4';
  chars[16] = ((Number.parseInt(chars[16] ?? '0', 16) & 0x3) | 0x8).toString(
    16,
  );
  return `${chars.slice(0, 8).join('')}-${chars.slice(8, 12).join('')}-${chars
    .slice(12, 16)
    .join('')}-${chars.slice(16, 20).join('')}-${chars.slice(20, 32).join('')}`;
}

function toAsnStatus(
  status: InboundShipmentStatus,
): MobileAsnLookupResponseDto['status'] {
  switch (status) {
    case InboundShipmentStatus.DISCREPANCY:
      return 'DISCREPANCY_PENDING';
    case InboundShipmentStatus.DRAFT:
    case InboundShipmentStatus.SUBMITTED:
    case InboundShipmentStatus.ARRIVED:
    case InboundShipmentStatus.RECEIVING:
    case InboundShipmentStatus.READY_FOR_PUTAWAY:
    case InboundShipmentStatus.COMPLETED:
    case InboundShipmentStatus.CANCELLED:
      return status;
  }
}

function toReceiptStatus(status: string): MobileInspectionSessionDto['status'] {
  switch (status) {
    case 'RECEIVING':
    case 'COUNTED':
    case 'AWAITING_SELLER_CONFIRMATION':
    case 'COMPLETED':
      return status;
    case 'APPROVED':
      return 'COUNTED';
    default:
      throw conflict(
        'INBOUND.MOBILE_STATE_CONFLICT',
        `Phiên nhận hàng đang ở trạng thái không hỗ trợ: ${status}`,
      );
  }
}

function evidenceContentType(
  value: string,
): MobileVideoEvidenceSummaryDto['contentType'] {
  switch (value) {
    case 'image/jpeg':
    case 'image/png':
    case 'image/webp':
    case 'video/mp4':
    case 'video/webm':
      return value;
    default:
      throw conflict(
        'INBOUND.MOBILE_INVALID_EVIDENCE',
        `Loại bằng chứng không hỗ trợ: ${value}`,
      );
  }
}

function toDateOnly(value: Date | null): string | null {
  return value === null ? null : value.toISOString().slice(0, 10);
}

function mobileLines(
  asn: AsnSummary,
  policies: ReadonlyMap<string, MobileAsnLineDto['receiptPolicy']>,
): MobileAsnLineDto[] {
  return asn.lines.map((line) => ({
    inboundLineId: line.id,
    lineNo: line.lineNo,
    productId: line.productId,
    sku: line.sku,
    productName: line.productName,
    declaredQty: line.declaredQty,
    declaredLotCode: line.declaredLotCode,
    declaredExpiryOn: toDateOnly(line.declaredExpiryOn),
    receiptPolicy: policies.get(line.productId),
  }));
}

function needsSeparateWarehouseReview(workspace: CountWorkspace): boolean {
  return workspace.lines.some(
    (line) => line.trackLot || line.trackExpiry || line.manufactureRequired,
  );
}

function canAutoApproveTrackedReceipt(
  asn: AsnSummary,
  workspace: CountWorkspace,
  outcome: SubmitMobileCountDto['outcome'],
): boolean {
  if (outcome !== 'MATCHED') return false;
  const declaredCodes = new Map(
    asn.lines.map((line) => [line.id, line.declaredLotCode?.trim()]),
  );
  return workspace.lines.every((line) => {
    const count = line.count;
    if (
      !count ||
      count.receivedQty !== line.declaredQty ||
      line.trackExpiry ||
      line.manufactureRequired ||
      count.lots.some(
        (lot) =>
          lot.quarantinedQty !== 0 ||
          (lot.lotStatus !== 'SELLABLE' && lot.lotStatus !== 'NEAR_EXPIRY'),
      )
    )
      return false;
    if (!line.trackLot) return true;
    const code = declaredCodes.get(line.id);
    const [lot] = count.lots;
    return (
      !!code &&
      count.lots.length === 1 &&
      lot?.lotCode === code &&
      lot.lotCodeSource === 'PACKAGING' &&
      lot.receivedQty > 0 &&
      lot.receivedQty === count.receivedQty
    );
  });
}

function countLots(
  workspace: CountWorkspace,
): readonly { readonly line: WorkspaceLine; readonly lot: WorkspaceLot }[] {
  return workspace.lines.flatMap((line) =>
    (line.count?.lots ?? []).map((lot) => ({ line, lot })),
  );
}

/**
 * Production adapter: maps the mobile wizard onto the existing inbound/putaway
 * workflow (arrival, evidence, count, QC, review, stock post, plan, override,
 * assign, confirm) so RLS actions and PostgreSQL triggers stay intact.
 */
@Injectable()
export class MobileInboundServiceAdapter {
  constructor(
    private readonly asns: AsnService,
    private readonly arrivals: AsnArrivalService,
    private readonly counts: ReceiptCountService,
    private readonly inspections: ReceiptInspectionService,
    private readonly discrepancies: ReceiptDiscrepancyService,
    private readonly reviews: ReceiptReviewService,
    private readonly stocks: ReceiptStockService,
    private readonly planningQueue: PutawayPlanningQueue,
    private readonly putaways: PutawayConfirmationService,
    private readonly overrides: PutawayBinOverrideService,
    private readonly evidence: ReceiptEvidenceService,
    private readonly db: PrismaService,
  ) {}

  async lookup(
    principal: AuthPrincipal,
    warehouseId: string,
    code: string,
  ): Promise<MobileAsnLookupResponseDto> {
    const asn = await this.findAsn(principal, warehouseId, code.trim());
    const workspace = await this.findWorkspace(principal, warehouseId, asn.id);
    return {
      asnId: asn.id,
      asnCode: asn.asnCode,
      externalReference: asn.externalReference,
      sellerName: await this.sellerName(principal, warehouseId, asn.tenantId),
      warehouseId,
      status: toAsnStatus(asn.status),
      cartonCount: asn.cartonCount,
      asnVersion: asn.version,
      receiptId: workspace?.receiptId ?? null,
      receiptVersion: workspace?.version ?? null,
      lines: mobileLines(
        asn,
        await this.inboundPolicies(principal, warehouseId, asn.id),
      ),
    };
  }

  async startInspection(
    principal: AuthPrincipal,
    warehouseId: string,
    asnId: string,
    expectedAsnVersion: number,
  ): Promise<MobileInspectionSessionDto> {
    const asn = await this.asns.get(
      asnId,
      this.context(principal, 'asn.read', warehouseId),
    );
    let workspace = await this.findWorkspace(principal, warehouseId, asn.id);
    if (!workspace) {
      await this.arrivals.checkIn(
        asn.id,
        expectedAsnVersion,
        this.context(principal, 'asn_arrival.create', warehouseId),
      );
      workspace = await this.requireWorkspace(principal, warehouseId, asn.id);
    }
    if (workspace.status === 'COMPLETED' || workspace.status === 'CANCELLED') {
      throw conflict(
        'INBOUND.RECEIPT_STATE_INVALID',
        'Phiếu nhận hàng đã đóng, không thể bắt đầu kiểm hàng.',
      );
    }
    const startedAt = await this.receiptStartedAt(
      principal,
      warehouseId,
      workspace.receiptId,
    );
    return {
      asnId: asn.id,
      asnCode: asn.asnCode,
      sellerName: await this.sellerName(principal, warehouseId, asn.tenantId),
      receiptId: workspace.receiptId,
      receiptVersion: workspace.version,
      receivingRound: workspace.receivingRound,
      // Counting records evidence without advancing the receipt until warehouse QC.
      status:
        workspace.status === 'RECEIVING' &&
        needsSeparateWarehouseReview(workspace) &&
        workspace.lines.every((line) => line.count !== null)
          ? 'COUNTED'
          : toReceiptStatus(workspace.status),
      startedAt,
      lines: mobileLines(
        asn,
        await this.inboundPolicies(principal, warehouseId, asn.id),
      ),
    };
  }

  private async inboundPolicies(
    principal: AuthPrincipal,
    warehouseId: string,
    asnId: string,
  ) {
    return this.db.withOrcaActor(
      this.context(principal, 'asn.read', warehouseId),
      async (tx) => {
        const policies = await tx.$queryRaw<
          { productId: string; policy: MobileAsnLineDto['receiptPolicy'] }[]
        >`
        SELECT product_id AS "productId", public.orca_asn_receipt_policy(${asnId}::uuid,product_id) AS policy
        FROM (SELECT DISTINCT product_id FROM inbound_lines WHERE inbound_shipment_id=${asnId}::uuid) products
      `;
        return new Map(policies.map((row) => [row.productId, row.policy]));
      },
    );
  }

  async lookupBin(
    principal: AuthPrincipal,
    warehouseId: string,
    code: string,
  ): Promise<MobileBinLookupResponseDto> {
    const scanned = code.trim();
    if (!scanned) throw invalid('Mã vị trí kệ kho không được để trống.');
    const row = await this.db.withOrcaActor(
      this.context(principal, 'asn.read', warehouseId),
      (tx) =>
        tx.binLocation.findFirst({
          where: {
            warehouseId,
            isActive: true,
            OR: [{ code: scanned }, { barcode: scanned }],
          },
          select: {
            id: true,
            warehouseId: true,
            zoneId: true,
            code: true,
            barcode: true,
            maxWeightG: true,
            maxVolumeM3: true,
            orcaZone: { select: { code: true, zoneType: true } },
          },
        }),
    );
    if (!row) {
      throw new ApplicationError({
        category: 'NOT_FOUND',
        code: 'INBOUND.BIN_NOT_FOUND',
        message: 'Không tìm thấy vị trí kệ kho',
      });
    }
    const stocks = await this.db.withOrcaActor(
      this.context(principal, 'asn.read', warehouseId),
      (tx) =>
        tx.inventoryStock.findMany({
          where: { warehouseId, binId: row.id },
          select: {
            onHandQty: true,
            unitWeightG: true,
            unitVolumeM3: true,
          },
        }),
    );
    let usedWeightG = 0;
    let usedVolumeMicros = 0;
    for (const stock of stocks) {
      usedWeightG += stock.onHandQty * (stock.unitWeightG ?? 0);
      usedVolumeMicros +=
        stock.onHandQty *
        (stock.unitVolumeM3
          ? Math.round(Number(stock.unitVolumeM3) * 1_000_000)
          : 0);
    }
    const zoneType = row.orcaZone.zoneType;
    if (
      zoneType !== 'RECEIVING' &&
      zoneType !== 'STORAGE' &&
      zoneType !== 'QUARANTINE'
    ) {
      throw businessRule(
        'INBOUND.MOBILE_INVALID_BIN_ZONE',
        'Kệ này không phải vị trí lưu kho hợp lệ.',
      );
    }
    const maxWeightG = Number(row.maxWeightG);
    const maxVolumeMicros = Math.round(Number(row.maxVolumeM3) * 1_000_000);
    return {
      binId: row.id,
      binCode: row.code,
      barcode: row.barcode,
      warehouseId: row.warehouseId,
      zoneId: row.zoneId,
      zoneCode: row.orcaZone.code,
      zoneType,
      availableWeightG: Math.max(0, maxWeightG - usedWeightG),
      availableVolumeM3: (
        Math.max(0, maxVolumeMicros - usedVolumeMicros) / 1_000_000
      ).toFixed(6),
    };
  }

  async presignEvidence(
    principal: AuthPrincipal,
    warehouseId: string,
    asnId: string,
    input: PresignMobileVideoDto,
  ): Promise<PresignMobileVideoResponseDto> {
    const workspace = await this.requireWorkspace(
      principal,
      warehouseId,
      asnId,
    );
    const expectedRound = input.expectedRound ?? workspace.receivingRound;
    const result = await this.evidence.presign(
      asnId,
      null,
      {
        operationKey: input.operationKey,
        expectedRound,
        contentType: input.contentType,
        fileSizeBytes: input.fileSizeBytes,
        sha256: input.sha256,
        note: input.note,
      },
      this.context(principal, 'asn_evidence.create', warehouseId),
    );
    const objectKey = await this.evidenceObjectKey(
      principal,
      warehouseId,
      result.evidence.id,
    );
    return {
      evidenceId: result.evidence.id,
      uploadUrl: result.upload?.uploadUrl ?? '',
      method: result.upload?.method ?? 'PUT',
      expiresInSeconds: result.upload?.expiresInSeconds ?? 0,
      objectKey,
      // R2/S3 signs x-amz-checksum-sha256; dropping it makes the PUT fail.
      headers: result.upload?.headers ?? {},
    };
  }

  async confirmEvidence(
    principal: AuthPrincipal,
    warehouseId: string,
    asnId: string,
    evidenceId: string,
  ): Promise<ConfirmMobileVideoResponseDto> {
    const result = await this.evidence.confirm(
      asnId,
      null,
      evidenceId,
      this.context(principal, 'asn_evidence.update', warehouseId),
    );
    const row = await this.db.withOrcaActor(
      this.context(principal, 'asn_evidence.read', warehouseId),
      (tx) =>
        tx.receiptEvidence.findUnique({
          where: { id: result.id },
          select: {
            receiptId: true,
            contentType: true,
            fileSizeBytes: true,
            sha256: true,
            verifiedAt: true,
          },
        }),
    );
    if (!row?.verifiedAt) {
      throw conflict(
        'INBOUND.VIDEO_EVIDENCE_NOT_VERIFIED',
        'Video bằng chứng chưa được xác nhận.',
      );
    }
    return {
      evidenceId: result.id,
      receiptId: row.receiptId ?? '',
      contentType: evidenceContentType(row.contentType),
      fileSizeBytes: row.fileSizeBytes,
      sha256: row.sha256,
      verifiedAt: row.verifiedAt.toISOString(),
    };
  }

  async listEvidence(
    principal: AuthPrincipal,
    warehouseId: string,
    asnId: string,
  ): Promise<readonly MobileVideoEvidenceSummaryDto[]> {
    const workspace = await this.requireWorkspace(
      principal,
      warehouseId,
      asnId,
    );
    const rows = await this.db.withOrcaActor(
      this.context(principal, 'asn_evidence.read', warehouseId),
      (tx) =>
        tx.receiptEvidence.findMany({
          where: {
            receiptId: workspace.receiptId,
            receivingRecordId: null,
            deletedAt: null,
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
    );
    return rows.map((row) => ({
      evidenceId: row.id,
      receiptId: row.receiptId ?? workspace.receiptId,
      contentType: evidenceContentType(row.contentType),
      fileSizeBytes: row.fileSizeBytes,
      sha256: row.sha256,
      receivingRound: row.receivingRound,
      createdAt: row.createdAt.toISOString(),
      verifiedAt: row.verifiedAt?.toISOString() ?? null,
      objectKey: row.objectKey,
    }));
  }

  async submitCount(
    principal: AuthPrincipal,
    warehouseId: string,
    asnId: string,
    input: SubmitMobileCountDto,
  ): Promise<MobileCountSubmissionResultDto> {
    const asn = await this.asns.get(
      asnId,
      this.context(principal, 'asn.read', warehouseId),
    );
    let workspace = await this.requireWorkspace(principal, warehouseId, asnId);
    const existingReview = await this.findReviewByRequestKey(
      principal,
      warehouseId,
      asn.tenantId,
      input.operationKey,
    );
    const reviewReason =
      (input.discrepancyNote ?? '').trim() || 'Warehouse Staff self-review';
    if (existingReview) {
      if (
        existingReview.receiptId !== workspace.receiptId ||
        existingReview.receivingRound !== workspace.receivingRound ||
        existingReview.reviewedByPlatformUserId !== principal.userId ||
        existingReview.decision !== 'APPROVE' ||
        existingReview.reason !== reviewReason ||
        (workspace.status !== 'APPROVED' && workspace.status !== 'COMPLETED')
      )
        throw conflict(
          'INBOUND.MOBILE_STATE_CONFLICT',
          'Lần gửi lại không khớp với lần kiểm đếm đã hoàn tất.',
        );
    } else if (workspace.status !== 'RECEIVING') {
      throw conflict(
        'INBOUND.RECEIPT_STATE_INVALID',
        'Phiên nhận hàng không ở trạng thái kiểm đếm.',
      );
    }
    await this.assertVideoEvidence(
      principal,
      warehouseId,
      workspace,
      input.videoEvidenceId,
    );
    const actualByLine = this.validateCountInput(input, workspace);
    const receivingRound = workspace.receivingRound;

    for (const line of workspace.lines) {
      const submitted = input.lines.find(
        (item) => item.inboundLineId === line.id,
      );
      if (
        (actualByLine.get(line.id) ?? 0) > 0 &&
        line.trackLot &&
        !submitted?.lots?.length
      ) {
        throw conflict(
          'INBOUND.MOBILE_LOT_DETAILS_REQUIRED',
          'Phiếu này cần kiểm theo lô. Hãy cập nhật ứng dụng hoặc mở phiếu trong màn Kiểm nhận trên web.',
        );
      }
    }
    await this.assertCountOwnership(principal, asn, workspace);
    for (const line of workspace.lines) {
      const actual = actualByLine.get(line.id);
      if (actual === undefined)
        throw invalid('Thiếu số lượng thực nhận cho một dòng hàng.');
      const lineInput = input.lines.find(
        (candidate) => candidate.inboundLineId === line.id,
      );
      const lots = lineInput?.lots ?? [];
      await this.counts.record(
        asnId,
        {
          operationKey: operationKeyFor(input.operationKey, `count:${line.id}`),
          expectedVersion: workspace.version,
          inboundLineId: line.id,
          receivedQty: actual,
          lots,
          generateLotCodes:
            line.trackLot && lots.some((lot) => !lot.lotCode?.trim()),
        },
        this.context(principal, 'asn_count.create', warehouseId),
      );
      workspace = await this.requireWorkspace(principal, warehouseId, asnId);
      if (workspace.receivingRound !== receivingRound)
        throw conflict(
          'INBOUND.VERSION_CONFLICT',
          'Phiếu đã chuyển sang vòng kiểm đếm mới. Vui lòng tải lại phiếu.',
        );
    }
    await this.assertCountOwnership(principal, asn, workspace);

    if (existingReview) {
      // Replaying the count operations above verifies the normalized intent
      // before retrying stock recognition. Already posted lots are skipped.
      if (workspace.status === 'APPROVED') {
        await this.postReceivingStock(
          principal,
          warehouseId,
          asn,
          input.operationKey,
          workspace,
        );
        workspace = await this.requireWorkspace(principal, warehouseId, asnId);
      }
      return this.buildCountResult(
        asnId,
        workspace,
        input,
        actualByLine,
        existingReview.reviewedAt.toISOString(),
        principal.userId,
      );
    }
    const hasTrackedPolicy = needsSeparateWarehouseReview(workspace);
    if (
      hasTrackedPolicy &&
      !canAutoApproveTrackedReceipt(asn, workspace, input.outcome)
    ) {
      return {
        ...this.buildCountResult(
          asnId,
          workspace,
          input,
          actualByLine,
          new Date().toISOString(),
          principal.userId,
        ),
        receiptStatus: 'COUNTED',
        sellerNotified: false,
        requiresWarehouseReview: true,
      };
    }

    const outcome = input.outcome;
    for (const { lot } of countLots(workspace)) {
      // Quantity differences keep the intact received units accepted. Only
      // damaged units go to quarantine; this mobile form does not record damage.
      await this.inspections.propose(
        asnId,
        lot.recordId,
        {
          operationKey: operationKeyFor(
            input.operationKey,
            `qc:${lot.recordId}`,
          ),
          expectedVersion: workspace.version,
          acceptedQty: lot.receivedQty,
          quarantinedQty: 0,
          rejectedQty: 0,
          reasonCode: 'NONE',
          reason: '',
          photoIds: [],
        },
        this.context(principal, 'asn_qc.create', warehouseId),
      );
      workspace = await this.requireWorkspace(principal, warehouseId, asnId);
    }

    if (outcome === 'DISCREPANCY') {
      for (const line of workspace.lines) {
        const actual = actualByLine.get(line.id) ?? 0;
        if (actual === line.declaredQty) continue;
        const report = await this.discrepancies.report(
          asnId,
          {
            operationKey: operationKeyFor(
              input.operationKey,
              `discrepancy:${line.id}`,
            ),
            expectedVersion: workspace.version,
            inboundLineId: line.id,
            discrepancyType: actual < line.declaredQty ? 'SHORT' : 'OVER',
            reason: (input.discrepancyNote ?? '').trim(),
          },
          this.context(principal, 'asn_discrepancy.create', warehouseId),
        );
        await this.insertSellerDiscrepancyNotification(
          principal,
          warehouseId,
          asn,
          workspace.receiptId,
          line,
          actual,
          report.id,
          input.operationKey,
        );
        workspace = await this.requireWorkspace(principal, warehouseId, asnId);
      }
    }

    const reviewState = await this.reviews.get(
      asnId,
      this.context(principal, 'asn_review.read', warehouseId),
    );
    if (!reviewState.ready || !reviewState.canApprove) {
      throw conflict(
        'INBOUND.MOBILE_REVIEW_NOT_READY',
        `Chưa đủ chứng từ để duyệt: ${reviewState.blockers
          .map((blocker) => blocker.code)
          .join(', ')}`,
      );
    }
    const review = {
      operationKey: operationKeyFor(input.operationKey, 'review'),
      expectedVersion: workspace.version,
      decision: 'APPROVE' as const,
      reason: reviewReason,
      inspectionIds: reviewState.inspectionIds,
      discrepancyIds: reviewState.discrepancyIds,
    };
    if (hasTrackedPolicy) {
      await this.reviews.finalize(
        asnId,
        review,
        this.context(principal, 'asn_review.update', warehouseId),
      );
    } else {
      await this.reviews.decide(
        asnId,
        review,
        this.context(principal, 'asn_review.create', warehouseId),
      );
    }
    workspace = await this.requireWorkspace(principal, warehouseId, asnId);

    await this.postReceivingStock(
      principal,
      warehouseId,
      asn,
      input.operationKey,
      workspace,
    );
    workspace = await this.requireWorkspace(principal, warehouseId, asnId);
    return this.buildCountResult(
      asnId,
      workspace,
      input,
      actualByLine,
      new Date().toISOString(),
      principal.userId,
    );
  }

  private buildCountResult(
    asnId: string,
    workspace: CountWorkspace,
    input: SubmitMobileCountDto,
    actualByLine: ReadonlyMap<string, number>,
    countedAt: string,
    countedByUserId: string,
  ): MobileCountSubmissionResultDto {
    const outcome = input.outcome;
    return {
      asnId,
      receiptId: workspace.receiptId,
      receiptVersion: workspace.version,
      outcome,
      receiptStatus:
        workspace.status === 'COMPLETED'
          ? 'COMPLETED'
          : outcome === 'DISCREPANCY'
            ? 'AWAITING_SELLER_CONFIRMATION'
            : 'COUNTED',
      videoEvidenceId: input.videoEvidenceId,
      sellerNotified: outcome === 'DISCREPANCY',
      countedByUserId,
      countedAt,
      lines: workspace.lines.map((line) => {
        const actual = actualByLine.get(line.id) ?? 0;
        const record = line.count?.lots[0];
        return {
          inboundLineId: line.id,
          receivingRecordId: record?.recordId ?? '',
          sku: line.sku,
          productName: line.productName,
          declaredQty: line.declaredQty,
          receivedQty: actual,
          varianceQty: actual - line.declaredQty,
          discrepancyStatus:
            outcome === 'DISCREPANCY' && actual !== line.declaredQty
              ? ('AWAITING_SELLER_CONFIRMATION' as const)
              : ('NONE' as const),
        };
      }),
    };
  }

  private async findReviewByRequestKey(
    principal: AuthPrincipal,
    warehouseId: string,
    tenantId: string,
    requestKey: string,
  ) {
    return this.db.withOrcaActor(
      this.context(principal, 'asn_review.read', warehouseId),
      (tx) =>
        tx.receiptReview.findFirst({
          where: {
            tenantId,
            operationKey: operationKeyFor(requestKey, 'review'),
          },
          select: {
            receiptId: true,
            receivingRound: true,
            reviewedAt: true,
            reviewedByPlatformUserId: true,
            decision: true,
            reason: true,
          },
        }),
    );
  }

  async preparePutaway(
    principal: AuthPrincipal,
    warehouseId: string,
    asnId: string,
    retryFailed: boolean,
  ): Promise<MobilePutawayPreparationDto> {
    const context = this.context(principal, 'asn.read', warehouseId);
    const asn = await this.asns.get(asnId, context);
    const workspace = await this.requireWorkspace(
      principal,
      warehouseId,
      asnId,
    );
    const result = (
      status: MobilePutawayPreparationDto['status'],
      reason: MobilePutawayPreparationReason | null,
    ): MobilePutawayPreparationDto => ({
      asnId,
      receiptId: workspace.receiptId,
      receiptVersion: workspace.version,
      status,
      reason,
    });

    if (workspace.status === 'COMPLETED') {
      const hasReceivedUnits = countLots(workspace).length > 0;
      return result(
        'NO_PUTAWAY',
        hasReceivedUnits ? 'ALREADY_COMPLETED' : 'NO_ACCEPTED_STOCK',
      );
    }
    if (workspace.status === 'CANCELLED')
      throw conflict(
        'INBOUND.RECEIPT_STATE_INVALID',
        'Phiếu nhận hàng đã hủy.',
      );
    if (workspace.lines.some((line) => !line.count))
      return result('BLOCKED', 'COUNT_REQUIRED');
    if (workspace.status !== 'APPROVED')
      return result('BLOCKED', 'QC_REQUIRED');

    const records = await this.putawayRecords(context, workspace);
    if (records.length !== countLots(workspace).length)
      return result('BLOCKED', 'QC_REQUIRED');
    const accepted = records.filter((record) => record.acceptedQty > 0);
    if (!accepted.length) {
      return records.some((record) => record.quarantinedQty > 0)
        ? result('BLOCKED', 'QUARANTINED')
        : result('NO_PUTAWAY', 'NO_ACCEPTED_STOCK');
    }

    const tasks = await this.loadTasks(
      principal,
      warehouseId,
      accepted.map((record) => record.id),
      TASK_STATE_SELECT,
    );
    const uncovered = this.uncoveredRecords(accepted, tasks);
    if (tasks.some((task) => this.assignedToAnother(task, principal.userId)))
      return result('BLOCKED', 'TASK_ASSIGNED_TO_OTHER');
    if (!uncovered.length) {
      return tasks.some((task) => task.status !== 'COMPLETED')
        ? result('READY', null)
        : result('NO_PUTAWAY', 'ALREADY_COMPLETED');
    }

    const waiting = await this.putaways.waitingForAsn(context, asnId);
    const reasons = new Map(
      waiting.map((item) => [item.receivingRecordId, item.reason]),
    );
    const blockers = uncovered.map((record) => reasons.get(record.id));
    const firstBlocker = blockers.find(
      (reason) => reason !== undefined && reason !== 'PLANNING',
    );
    if (firstBlocker) return result('BLOCKED', firstBlocker);
    if (blockers.some((reason) => reason === undefined)) {
      // The planner can commit between the task and waiting reads.
      const freshTasks = await this.loadTasks(
        principal,
        warehouseId,
        accepted.map((record) => record.id),
        TASK_STATE_SELECT,
      );
      if (!this.uncoveredRecords(accepted, freshTasks).length) {
        if (
          freshTasks.some((task) =>
            this.assignedToAnother(task, principal.userId),
          )
        )
          return result('BLOCKED', 'TASK_ASSIGNED_TO_OTHER');
        return freshTasks.some((task) => task.status !== 'COMPLETED')
          ? result('READY', null)
          : result('NO_PUTAWAY', 'ALREADY_COMPLETED');
      }
      return result('BLOCKED', 'TASK_NOT_AVAILABLE');
    }
    // Scheduling uses DB-derived ids. Recheck live assignment in a scoped actor read.
    const live = await this.putawayRecords(context, workspace);
    const eligible = new Set(
      live
        .filter((record) => record.acceptedQty > 0)
        .map((record) => record.id),
    );
    if (uncovered.some((record) => !eligible.has(record.id)))
      return result('BLOCKED', 'TASK_NOT_AVAILABLE');
    let planningFailed = false;
    for (const record of uncovered) {
      const queued = await this.planningQueue.request(
        { receivingRecordId: record.id, tenantId: asn.tenantId },
        retryFailed,
      );
      if (queued === 'PLANNING_FAILED') planningFailed = true;
    }
    return planningFailed
      ? result('BLOCKED', 'PLANNING_FAILED')
      : result('WAITING', 'PLANNING');
  }

  private putawayRecords(context: DatabaseContext, workspace: CountWorkspace) {
    const recordIds = countLots(workspace).map(({ lot }) => lot.recordId);
    return this.db.withOrcaActor(context, (tx) =>
      tx.receivingRecord.findMany({
        where: {
          id: { in: recordIds },
          receiptId: workspace.receiptId,
          warehouseId: context.warehouseId,
          qcState: 'APPROVED',
        },
        select: { id: true, acceptedQty: true, quarantinedQty: true },
        orderBy: { id: 'asc' },
      }),
    );
  }

  private uncoveredRecords<T extends { id: string; acceptedQty: number }>(
    records: readonly T[],
    tasks: readonly TaskState[],
  ): T[] {
    const planned = new Map<string, number>();
    for (const task of tasks) {
      if (task.receivingRecordId && task.status !== 'CANCELLED')
        planned.set(
          task.receivingRecordId,
          (planned.get(task.receivingRecordId) ?? 0) + task.qty,
        );
    }
    return records.filter(
      (record) => (planned.get(record.id) ?? 0) < record.acceptedQty,
    );
  }

  private assignedToAnother(task: TaskState, userId: string): boolean {
    return (
      task.status === 'ASSIGNED' && task.assignedToPlatformUserId !== userId
    );
  }

  async confirmPutaway(
    principal: AuthPrincipal,
    warehouseId: string,
    asnId: string,
    input: ConfirmMobilePutawayDto,
  ): Promise<MobilePutawayCompletionDto> {
    if (
      !Number.isInteger(input.expectedReceiptVersion) ||
      input.expectedReceiptVersion < 1
    ) {
      throw invalid('expectedReceiptVersion phải là số nguyên dương.');
    }
    const asn = await this.asns.get(
      asnId,
      this.context(principal, 'asn.read', warehouseId),
    );
    const workspace = await this.requireWorkspace(
      principal,
      warehouseId,
      asnId,
    );
    const bin = await this.findBin(
      principal,
      warehouseId,
      input.scannedBinCode.trim(),
    );
    if (!bin) {
      throw new ApplicationError({
        category: 'NOT_FOUND',
        code: 'INBOUND.BIN_NOT_FOUND',
        message: 'Không tìm thấy vị trí kệ kho',
      });
    }
    const records = await this.putawayRecords(
      this.context(principal, 'asn.read', warehouseId),
      workspace,
    );
    const accepted = records.filter((record) => record.acceptedQty > 0);
    const recordIds = accepted.map((record) => record.id);
    const taskStates = await this.loadTasks(
      principal,
      warehouseId,
      recordIds,
      TASK_STATE_SELECT,
    );
    if (
      taskStates.length === 0 ||
      records.length !== countLots(workspace).length ||
      this.uncoveredRecords(accepted, taskStates).length > 0
    ) {
      throw conflict(
        'INBOUND.MOBILE_PUTAWAY_NOT_PLANNED',
        'Chưa có tác vụ cất kệ cho phiếu nhận hàng này.',
      );
    }

    if (
      taskStates.some((task) => this.assignedToAnother(task, principal.userId))
    ) {
      throw conflict(
        'INBOUND.MOBILE_PUTAWAY_ASSIGNED_TO_OTHER',
        'Tác vụ cất kệ đang được giao cho nhân viên khác.',
      );
    }

    // A fully completed replay is idempotent and may carry a stale version.
    const hasPendingTasks = taskStates.some(
      (task) => task.status !== 'COMPLETED',
    );
    if (hasPendingTasks && workspace.version !== input.expectedReceiptVersion) {
      throw conflict(
        'INBOUND.VERSION_CONFLICT',
        'Phiên nhận hàng đã thay đổi, vui lòng tải lại trước khi cất hàng.',
      );
    }

    if (hasPendingTasks) {
      await this.putaways.assertLabelsVerified(
        taskStates
          .filter((task) => task.status !== 'COMPLETED')
          .map((task) => task.id),
        bin.id,
        this.context(principal, 'inventory.update', warehouseId),
      );
    }
    for (const initial of taskStates) {
      if (initial.status !== 'COMPLETED') {
        let task = await this.requireTask(principal, warehouseId, initial.id);
        if (task.toBinId !== bin.id && task.confirmedQty === 0) {
          await this.overrides.overrideMobileDestination(
            task.id,
            {
              operationKey: operationKeyFor(
                input.operationKey,
                `override:${task.id}`,
              ),
              expectedVersion: task.version,
              toBinId: bin.id,
              reason: 'Mobile scanned storage bin',
            },
            this.context(principal, 'putaway.update', warehouseId),
          );
          task = await this.requireTask(principal, warehouseId, task.id);
        }
        if (task.status === 'OPEN') {
          await this.putaways.assign(
            task.id,
            {
              operationKey: operationKeyFor(
                input.operationKey,
                `assign:${task.id}`,
              ),
              expectedVersion: task.version,
              assigneeId: principal.userId,
            },
            this.context(principal, 'putaway.update', warehouseId),
          );
          task = await this.requireTask(principal, warehouseId, task.id);
        }
        if (task.status === 'ASSIGNED') {
          await this.putaways.confirm(
            task.id,
            {
              operationKey: operationKeyFor(
                input.operationKey,
                `confirm:${task.id}`,
              ),
              expectedVersion: task.version,
              fromBinScan: task.orcaFromBin?.code ?? '',
              toBinScan: bin.barcode ?? bin.code,
              skuScan: task.orcaLot.orcaProduct.sku,
              lotScan: task.orcaLot.lotCode,
              qty: task.qty - task.confirmedQty,
              ...(task.toBinId === bin.id
                ? {}
                : { reason: 'Mobile scanned storage bin' }),
            },
            this.context(principal, 'inventory.update', warehouseId),
          );
          task = await this.requireTask(principal, warehouseId, task.id);
        }
      }
    }

    const tasks = await this.loadTasks(
      principal,
      warehouseId,
      recordIds,
      TASK_SELECT,
    );
    const effects: MobilePutawayLineEffectDto[] = [];
    for (const task of tasks) {
      const planned = { id: task.toBinId, code: task.orcaToBin.code };
      const placements = new Map<string, { code: string; qty: number }>();
      for (const action of task.actions) {
        const destination = action.destinationBin ?? planned;
        const prior = placements.get(destination.id);
        placements.set(destination.id, {
          code: destination.code,
          qty: (prior?.qty ?? 0) + (action.qty ?? 0),
        });
      }
      if (placements.size === 0)
        placements.set(planned.id, {
          code: planned.code,
          qty: task.confirmedQty,
        });
      for (const [binId, placement] of placements) {
        const stock = await this.findStock(
          principal,
          warehouseId,
          binId,
          task.lotId,
        );
        if (!stock) {
          throw conflict(
            'INBOUND.MOBILE_PUTAWAY_NOT_PLANNED',
            'Không tìm thấy tồn kho sau khi cất hàng.',
          );
        }
        effects.push({
          receivingRecordId: task.receivingRecordId ?? '',
          putawayTaskId: task.id,
          stockId: stock.id,
          lotId: task.lotId,
          lotCode: task.orcaLot.lotCode,
          toBinId: binId,
          toBinCode: placement.code,
          putawayQty: placement.qty,
          stockState:
            stock.stockState === 'SELLABLE' ? 'SELLABLE' : 'QUARANTINE',
        });
      }
    }
    const receipt = await this.receiptRow(principal, warehouseId, asnId);
    const openDiscrepancies = await this.db.withOrcaActor(
      this.context(principal, 'asn.read', warehouseId),
      (tx) =>
        tx.inboundDiscrepancy.count({
          where: { receiptId: workspace.receiptId, status: 'OPEN' },
        }),
    );
    const hasDiscrepancy =
      openDiscrepancies > 0 ||
      effects.some((effect) => effect.stockState === 'QUARANTINE');
    const putawayAt =
      tasks
        .map((task) => task.updatedAt.toISOString())
        .sort()
        .at(-1) ?? new Date().toISOString();
    return {
      asnId,
      asnCode: asn.asnCode,
      receiptId: workspace.receiptId,
      receiptVersion: receipt?.version ?? workspace.version,
      receiptStatus: hasDiscrepancy
        ? 'AWAITING_SELLER_CONFIRMATION'
        : 'COMPLETED',
      asnStatus: hasDiscrepancy ? 'DISCREPANCY_PENDING' : 'COMPLETED',
      binId: bin.id,
      binCode: bin.code,
      putawayByUserId: principal.userId,
      putawayAt,
      sellerNotificationQueued: hasDiscrepancy,
      effects,
    };
  }

  private async insertSellerDiscrepancyNotification(
    principal: AuthPrincipal,
    warehouseId: string,
    asn: AsnSummary,
    receiptId: string,
    line: WorkspaceLine,
    actualReceivedQty: number,
    discrepancyId: string,
    requestKey: string,
  ): Promise<void> {
    const id = operationKeyFor(requestKey, `seller-notified:${line.id}`);
    const sellerName = await this.sellerName(
      principal,
      warehouseId,
      asn.tenantId,
    );
    await this.db.withOrcaActor(
      this.context(principal, 'asn_discrepancy.create', warehouseId),
      (tx) =>
        tx.outboxEvent.createMany({
          // The reporting actor can insert this event, but cannot read the outbox.
          skipDuplicates: true,
          data: {
            id,
            tenantId: asn.tenantId,
            warehouseId,
            ownerScope: 'TENANT',
            aggregateType: 'inbound_discrepancy',
            aggregateId: discrepancyId,
            type: 'inbound.discrepancy.seller_notified',
            payload: {
              eventType: 'inbound.discrepancy.seller_notified',
              asnId: asn.id,
              asnCode: asn.asnCode,
              receiptId,
              discrepancyId,
              inboundLineId: line.id,
              sku: line.sku,
              declaredQty: line.declaredQty,
              actualReceivedQty,
              qty: Math.abs(actualReceivedQty - line.declaredQty),
              varianceQty: actualReceivedQty - line.declaredQty,
              reason: 'Quantity discrepancy recorded by warehouse staff',
              sellerName,
              occurredAt: new Date().toISOString(),
            },
            schemaVersion: 1,
          },
        }),
    );
  }

  private context(
    principal: AuthPrincipal,
    action: Parameters<typeof orcaDatabaseContext>[1],
    warehouseId: string,
  ): DatabaseContext {
    return orcaDatabaseContext(principal, action, { warehouseId });
  }

  private async findAsn(
    principal: AuthPrincipal,
    warehouseId: string,
    code: string,
  ): Promise<AsnSummary> {
    if (!code) throw invalid('Mã phiếu gửi hàng không được để trống.');
    const context = this.context(principal, 'asn.read', warehouseId);
    const page = await this.asns.list(
      { warehouseId, search: code, limit: 50 },
      context,
    );
    const exact =
      page.items.find((asn) => asn.asnCode === code) ??
      page.items.find((asn) => asn.externalReference === code);
    if (exact) return exact;
    const carton = await this.db.withOrcaActor(context, (tx) =>
      tx.inboundShipment.findFirst({
        where: {
          warehouseId,
          cartonLabelRefs: { array_contains: [code] },
          status: { notIn: ['DRAFT', 'CANCELLED'] },
        },
        select: { id: true },
      }),
    );
    if (!carton) throw asnNotFound();
    return this.asns.get(carton.id, context);
  }

  private async findWorkspace(
    principal: AuthPrincipal,
    warehouseId: string,
    asnId: string,
  ): Promise<CountWorkspace | null> {
    try {
      return await this.counts.get(
        asnId,
        this.context(principal, 'asn.read', warehouseId),
      );
    } catch (error) {
      if (
        error instanceof ApplicationError &&
        error.code === 'INBOUND.COUNT_NOT_FOUND'
      ) {
        return null;
      }
      throw error;
    }
  }

  private async requireWorkspace(
    principal: AuthPrincipal,
    warehouseId: string,
    asnId: string,
  ): Promise<CountWorkspace> {
    const workspace = await this.findWorkspace(principal, warehouseId, asnId);
    if (!workspace) {
      throw conflict(
        'INBOUND.RECEIPT_NOT_STARTED',
        'Chưa bắt đầu phiên kiểm hàng cho phiếu gửi hàng này.',
      );
    }
    return workspace;
  }

  private async sellerName(
    principal: AuthPrincipal,
    warehouseId: string,
    tenantId: string,
  ): Promise<string> {
    const row = await this.db.withOrcaActor(
      this.context(principal, 'asn.read', warehouseId),
      (tx) =>
        tx.tenant.findUnique({
          where: { id: tenantId },
          select: { name: true },
        }),
    );
    return row?.name ?? '';
  }

  private async receiptStartedAt(
    principal: AuthPrincipal,
    warehouseId: string,
    receiptId: string,
  ): Promise<string> {
    const row = await this.db.withOrcaActor(
      this.context(principal, 'asn.read', warehouseId),
      (tx) =>
        tx.inboundReceipt.findUnique({
          where: { id: receiptId },
          select: { startedAt: true },
        }),
    );
    return row?.startedAt.toISOString() ?? new Date().toISOString();
  }

  private async evidenceObjectKey(
    principal: AuthPrincipal,
    warehouseId: string,
    evidenceId: string,
  ): Promise<string> {
    const row = await this.db.withOrcaActor(
      this.context(principal, 'asn_evidence.read', warehouseId),
      (tx) =>
        tx.receiptEvidence.findUnique({
          where: { id: evidenceId },
          select: { objectKey: true },
        }),
    );
    return row?.objectKey ?? '';
  }

  private async assertVideoEvidence(
    principal: AuthPrincipal,
    warehouseId: string,
    workspace: CountWorkspace,
    evidenceId: string,
  ): Promise<void> {
    const row = await this.db.withOrcaActor(
      this.context(principal, 'asn_evidence.read', warehouseId),
      (tx) =>
        tx.receiptEvidence.findFirst({
          where: {
            id: evidenceId,
            receiptId: workspace.receiptId,
            receivingRound: workspace.receivingRound,
            receivingRecordId: null,
            contentType: { in: ['video/mp4', 'video/webm'] },
            verifiedAt: { not: null },
            deletedAt: null,
          },
          select: { id: true },
        }),
    );
    if (!row) {
      throw conflict(
        'INBOUND.VIDEO_EVIDENCE_NOT_VERIFIED',
        'Video bằng chứng chưa được xác nhận.',
      );
    }
  }

  private async assertCountOwnership(
    principal: AuthPrincipal,
    asn: AsnSummary,
    workspace: CountWorkspace,
  ): Promise<void> {
    const countIds = workspace.lines.flatMap((line) =>
      line.count ? [line.count.id] : [],
    );
    if (countIds.length === 0) return;
    const ownedCount = await this.db.withOrcaActor(
      this.context(principal, 'asn.read', asn.warehouseId),
      (tx) =>
        tx.receiptCount.count({
          where: {
            id: { in: countIds },
            receiptId: workspace.receiptId,
            receivingRound: workspace.receivingRound,
            tenantId: asn.tenantId,
            warehouseId: asn.warehouseId,
            countedByPlatformUserId: principal.userId,
          },
        }),
    );
    if (ownedCount !== countIds.length)
      throw conflict(
        'INBOUND.MOBILE_STATE_CONFLICT',
        'Biên bản kiểm đếm hiện tại thuộc về nhân viên khác.',
      );
  }

  private validateCountInput(
    input: SubmitMobileCountDto,
    workspace: CountWorkspace,
  ): ReadonlyMap<string, number> {
    if (!Array.isArray(input.lines)) {
      throw invalid('Danh sách dòng kiểm đếm không hợp lệ.');
    }
    const known = new Set(workspace.lines.map((line) => line.id));
    const seen = new Set<string>();
    const actual = new Map<string, number>();
    for (const line of input.lines) {
      if (!known.has(line.inboundLineId) || seen.has(line.inboundLineId)) {
        throw invalid('Danh sách dòng kiểm đếm không khớp với phiếu gửi hàng.');
      }
      if (
        !Number.isInteger(line.actualReceivedQty) ||
        line.actualReceivedQty < 0
      ) {
        throw invalid('Số lượng thực nhận phải là số nguyên không âm.');
      }
      seen.add(line.inboundLineId);
      actual.set(line.inboundLineId, line.actualReceivedQty);
    }
    if (seen.size !== workspace.lines.length) {
      throw invalid('Phải nhập đủ số lượng thực nhận cho mọi dòng hàng.');
    }
    const variance = workspace.lines.filter(
      (line) => actual.get(line.id) !== line.declaredQty,
    );
    if (input.outcome === 'MATCHED') {
      if (variance.length > 0) {
        throw businessRule(
          'INBOUND.MATCHED_QTY_MISMATCH',
          'Số lượng thực nhận phải khớp số lượng khai báo khi kết quả là MATCHED.',
        );
      }
      return actual;
    }
    if (input.outcome !== 'DISCREPANCY') {
      throw invalid('outcome phải là MATCHED hoặc DISCREPANCY.');
    }
    const note = (input.discrepancyNote ?? '').trim();
    if (note.length < 3 || note.length > 1000) {
      throw invalid('Ghi chú sai lệch phải có từ 3 đến 1000 ký tự.');
    }
    if (variance.length === 0) {
      throw businessRule(
        'INBOUND.DISCREPANCY_WITHOUT_VARIANCE',
        'Cần ít nhất một dòng có số lượng thực nhận khác số lượng khai báo.',
      );
    }
    return actual;
  }

  private async postReceivingStock(
    principal: AuthPrincipal,
    warehouseId: string,
    asn: AsnSummary,
    requestKey: string,
    workspace: CountWorkspace,
  ): Promise<void> {
    for (const { lot } of countLots(workspace)) {
      const view = await this.stocks.get(
        asn.id,
        lot.recordId,
        this.context(principal, 'asn.read', warehouseId),
      );
      if (!view.canPost) continue;
      const receivingBin = this.pickBin(
        view.bins,
        'RECEIVING',
        'primaryBlocker',
      );
      const quarantineBin = this.pickBin(
        view.bins,
        'QUARANTINE',
        'quarantineBlocker',
      );
      if (view.acceptedQty > 0 && !receivingBin) {
        throw businessRule(
          'INBOUND.MOBILE_RECEIVING_BIN_REQUIRED',
          'Không có kệ nhận hàng còn chỗ trống.',
        );
      }
      if (view.quarantinedQty > 0 && !quarantineBin) {
        throw businessRule(
          'INBOUND.MOBILE_QUARANTINE_BIN_REQUIRED',
          'Không có kệ cách ly còn chỗ trống.',
        );
      }
      const binId = receivingBin?.id ?? quarantineBin?.id;
      if (!binId) {
        throw businessRule(
          'INBOUND.MOBILE_RECEIVING_BIN_REQUIRED',
          'Không có kệ nhận hàng khả dụng.',
        );
      }
      await this.stocks.post(
        asn.id,
        lot.recordId,
        {
          operationKey: operationKeyFor(requestKey, `stock:${lot.recordId}`),
          expectedVersion: view.receiptVersion,
          binId,
          ...(quarantineBin ? { quarantineBinId: quarantineBin.id } : {}),
        },
        this.context(principal, 'inventory.update', warehouseId),
      );
    }
  }

  private pickBin(
    bins: readonly StockBin[],
    zoneType: 'RECEIVING' | 'QUARANTINE',
    blocker: 'primaryBlocker' | 'quarantineBlocker',
  ): StockBin | undefined {
    return bins.find(
      (bin) => bin.zoneType === zoneType && bin[blocker] === null,
    );
  }

  private async findBin(
    principal: AuthPrincipal,
    warehouseId: string,
    code: string,
  ): Promise<{
    readonly id: string;
    readonly code: string;
    readonly barcode: string | null;
  } | null> {
    return this.db.withOrcaActor(
      this.context(principal, 'asn.read', warehouseId),
      (tx) =>
        tx.binLocation.findFirst({
          where: {
            warehouseId,
            isActive: true,
            OR: [{ code }, { barcode: code }],
          },
          select: { id: true, code: true, barcode: true },
        }),
    );
  }

  private async loadTasks<Select extends Prisma.PutawayTaskSelect>(
    principal: AuthPrincipal,
    warehouseId: string,
    recordIds: readonly string[],
    select: Select,
  ): Promise<readonly Prisma.PutawayTaskGetPayload<{ select: Select }>[]> {
    return this.db.withOrcaActor(
      this.context(principal, 'putaway.read', warehouseId),
      (tx) =>
        tx.putawayTask.findMany({
          where: {
            receivingRecordId: { in: [...recordIds] },
            warehouseId,
            status: { not: 'CANCELLED' },
            operationKey: { startsWith: 'putaway-plan:' },
            taskKind: 'INBOUND',
          },
          select,
          orderBy: { id: 'asc' },
        }),
    );
  }

  private async requireTask(
    principal: AuthPrincipal,
    warehouseId: string,
    taskId: string,
  ): Promise<TaskRow> {
    const task = await this.db.withOrcaActor(
      this.context(principal, 'putaway.read', warehouseId),
      (tx) =>
        tx.putawayTask.findFirst({
          where: {
            id: taskId,
            warehouseId,
            OR: [
              { status: { in: ['OPEN', 'COMPLETED'] } },
              {
                status: 'ASSIGNED',
                assignedToPlatformUserId: principal.userId,
              },
            ],
          },
          select: TASK_SELECT,
        }),
    );
    if (!task) {
      throw conflict(
        'INBOUND.MOBILE_PUTAWAY_NOT_PLANNED',
        'Không tìm thấy tác vụ cất kệ.',
      );
    }
    return task;
  }

  private async findStock(
    principal: AuthPrincipal,
    warehouseId: string,
    binId: string,
    lotId: string,
  ): Promise<{
    readonly id: string;
    readonly stockState: string;
  } | null> {
    return this.db.withOrcaActor(
      this.context(principal, 'asn.read', warehouseId),
      (tx) =>
        tx.inventoryStock.findFirst({
          where: { warehouseId, binId, lotId },
          select: { id: true, stockState: true },
        }),
    );
  }

  private async receiptRow(
    principal: AuthPrincipal,
    warehouseId: string,
    asnId: string,
  ): Promise<{ readonly version: number; readonly status: string } | null> {
    return this.db.withOrcaActor(
      this.context(principal, 'asn.read', warehouseId),
      (tx) =>
        tx.inboundReceipt.findFirst({
          where: { inboundShipmentId: asnId, warehouseId },
          orderBy: { receivingRound: 'desc' },
          select: { version: true, status: true },
        }),
    );
  }
}
