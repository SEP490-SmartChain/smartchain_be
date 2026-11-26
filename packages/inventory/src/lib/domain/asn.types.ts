import type { InboundShipmentStatus } from '@prisma/client';
import type { OrcaRlsContext } from '@orca/db';
import type { CursorPaginatedData } from '@orca/shared';

export type AsnStatus = InboundShipmentStatus;

export interface CreateAsnLineInput {
  productId: string;
  declaredQty: number;
  declaredLotCode?: string;
  declaredExpiryOn?: string;
  lineNo?: number;
}

export interface CreateAsnInput {
  operationKey: string;
  warehouseId: string;
  externalReference?: string;
  expectedArrivalAt?: Date;
  cartonCount: number;
  lines: CreateAsnLineInput[];
}

export interface UpdateAsnInput {
  externalReference?: string;
  expectedArrivalAt?: Date | null;
  cartonCount?: number;
  lines?: CreateAsnLineInput[];
  version: number;
}

export interface AsnListFilter {
  warehouseId?: string;
  status?: AsnStatus;
  search?: string;
  cursor?: string;
  limit: number;
}

export interface AsnLineSummary {
  id: string;
  lineNo: number;
  productId: string;
  sku: string;
  productName: string;
  declaredQty: number;
  declaredLotCode: string | null;
  declaredExpiryOn: Date | null;
  receivedQty: number;
  acceptedQty: number;
  quarantinedQty: number;
  rejectedQty: number;
}

export interface AsnSummary {
  id: string;
  tenantId: string;
  warehouseId: string;
  asnCode: string;
  externalReference: string | null;
  status: AsnStatus;
  expectedArrivalAt: Date | null;
  arrivedAt: Date | null;
  submittedAt: Date | null;
  cartonLabelRefs: string[];
  cartonCount: number;
  cancellationReason: string | null;
  cancelledAt: Date | null;
  receiptIds: string[];
  reinspectionRequired?: boolean;
  discrepancyIds: string[];
  createdByUserId: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  lines: AsnLineSummary[];
}

export type AsnPage = CursorPaginatedData<AsnSummary>;

export interface AsnSkuOption {
  id: string;
  sku: string;
  name: string;
  trackLot: boolean;
  trackExpiry: boolean;
}

export interface AsnWarehouseOption {
  readonly id: string;
  readonly code: string;
  readonly name: string;
}

export type AsnWarehouseOptionPage = CursorPaginatedData<AsnWarehouseOption>;

export interface CancelAsnInput {
  version: number;
  reason: string;
}

export interface AsnWarehouseStorageCapacity {
  readonly warehouseId: string;
  readonly availableVolumeM3: string | null;
}

export interface AsnSubmitCheck {
  readonly warehouseId: string;
  readonly warehouseAllowance: number;
  readonly occupiedWarehouseCount: number;
  readonly projectedWarehouseCount: number;
  readonly declaredVolumeM3: string | null;
  readonly availableVolumeM3: string | null;
  readonly volumeFits: boolean | null;
}

export abstract class AsnRepository {
  abstract submitCheck(
    id: string,
    context: OrcaRlsContext,
  ): Promise<AsnSubmitCheck>;
  abstract warehouseStorageCapacity(
    warehouseId: string,
    context: OrcaRlsContext,
  ): Promise<AsnWarehouseStorageCapacity | null>;
  abstract skuOptions(
    filter: AsnListFilter,
    context: OrcaRlsContext,
  ): Promise<CursorPaginatedData<AsnSkuOption>>;
  abstract warehouseOptions(
    filter: AsnListFilter,
    context: OrcaRlsContext,
  ): Promise<AsnWarehouseOptionPage>;
  abstract list(
    filter: AsnListFilter,
    context: OrcaRlsContext,
  ): Promise<AsnPage>;
  abstract get(id: string, context: OrcaRlsContext): Promise<AsnSummary | null>;
  abstract create(
    input: CreateAsnInput,
    context: OrcaRlsContext,
  ): Promise<AsnSummary>;
  abstract update(
    id: string,
    input: UpdateAsnInput,
    context: OrcaRlsContext,
  ): Promise<AsnSummary>;
  abstract submit(
    id: string,
    version: number,
    context: OrcaRlsContext,
  ): Promise<AsnSummary>;
  abstract cancel(
    id: string,
    input: CancelAsnInput,
    context: OrcaRlsContext,
  ): Promise<AsnSummary>;
}
