export type ClaimStatus =
  | 'OPEN'
  | 'INVESTIGATING'
  | 'APPROVED'
  | 'REJECTED'
  | 'CREDITED';
export type ClaimResponsibility = 'ORCA_WAREHOUSE' | 'CARRIER' | 'SELLER';
export type ClaimCreditState =
  | 'NOT_APPROVED'
  | 'PENDING'
  | 'POSTED'
  | 'NOT_DUE';
export interface ClaimEvidence {
  readonly id: string;
  readonly contentType: string;
  readonly fileSizeBytes: number;
  readonly sha256: string;
  readonly verifiedAt: string | null;
  readonly createdAt: string;
  readonly canConfirm: boolean;
}
export interface ClaimHistory {
  readonly operationId: string;
  readonly kind: 'OPEN' | 'INVESTIGATE' | 'APPROVE' | 'REJECT';
  readonly actorScope: 'TENANT' | 'PLATFORM';
  readonly note: string;
  readonly createdAt: string;
}
export interface ClaimDocument {
  readonly id: string;
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly warehouseName: string;
  readonly fulfillmentOrderId: string;
  readonly fulfillmentItemId: string | null;
  readonly orderReference: string;
  readonly sequenceNo: number;
  readonly sku: string | null;
  readonly productName: string | null;
  readonly returnOrderId: string | null;
  readonly incidentType: 'LOST' | 'DAMAGED' | null;
  readonly description: string | null;
  readonly status: ClaimStatus;
  readonly responsibility: ClaimResponsibility | null;
  readonly version: number;
  readonly affectedQty: number;
  readonly declaredCostVnd: string;
  readonly declaredCostSource:
    | 'ORDER_SNAPSHOT'
    | 'SELLER_DECLARED'
    | 'OPS_DECLARED'
    | null;
  readonly contractCapVnd: string;
  readonly maximumCreditVnd: string;
  readonly approvedAmountVnd: string | null;
  readonly contractId: string | null;
  readonly investigationNote: string | null;
  readonly investigationCompletedAt: string | null;
  readonly decisionNote: string | null;
  readonly carrierDisputeId: string | null;
  readonly carrierDisputeStatus: string | null;
  readonly hasConfirmedShipment?: boolean;
  readonly shipmentTrackingNumber?: string | null;
  readonly carrierName?: string | null;
  readonly creditState: ClaimCreditState;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly canAddEvidence: boolean;
  readonly canInvestigate: boolean;
  readonly canDecide: boolean;
  readonly evidence: readonly ClaimEvidence[];
  readonly history: readonly ClaimHistory[];
}
export interface ClaimSourceOption {
  readonly fulfillmentItemId: string;
  readonly fulfillmentOrderId: string;
  readonly tenantId: string;
  readonly warehouseId: string;
  readonly orderReference: string;
  readonly sequenceNo: number;
  readonly sku: string | null;
  readonly productName: string | null;
  readonly parcelQty: number;
  readonly remainingQty: number;
  readonly declaredCostVnd: string | null;
}
export interface ClaimCommandResult {
  readonly id: string;
  readonly version: number;
  readonly status: ClaimStatus;
  readonly approvedAmountVnd: string | null;
  readonly creditState: ClaimCreditState;
}
