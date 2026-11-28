import type {
  RealtimeCategory,
  RealtimeRoleCode,
  RealtimeSeverity,
} from '@orca/shared';

export const OPS_SYNC_AREAS = {
  INBOUND_ASN: 'inbound.asn',
  INBOUND_RECEIPT: 'inbound.receipt',
  INBOUND_PUTAWAY: 'inbound.putaway',
  OUTBOUND_PICKING: 'outbound.picking',
  OUTBOUND_PACKING: 'outbound.packing',
  OUTBOUND_HANDOVER: 'outbound.handover',
  OUTBOUND_ORDERS: 'outbound.orders',
  SHIPMENTS_TRACKING: 'shipments.tracking',
  SLA_EXCEPTIONS: 'sla.exceptions',
  INVENTORY_STOCKS: 'inventory.stocks',
  INVENTORY_WITHDRAWALS: 'inventory.withdrawals',
  RETURNS_LIST: 'returns.list',
} as const;

export const OPS_EVENT_TOPICS = [
  // Flow 1 — Inbound
  'asn.submitted',
  'asn.cancelled',
  'asn.arrived',
  'inbound.discrepancy.seller_notified',
  'receipt.discrepancy_reported',
  'receipt.reviewed',
  'asn.received',
  'putaway.completed',
  // Flow 2 — Outbound Pipeline
  'pick.wave_ready',
  'pick.short_reported',
  'pick.short_replaced',
  'order.cancellation_requested',
  'order.picked_ready_for_packing',
  'shipment.label_ready',
  'shipment.label_failed',
  'shipment.seller_review_required',
  'parcel.handed_over',
  // Flow 3 — Shipment Tracking & Daily SLA
  'shipment.status_changed',
  'shipment.returned',
  'sla.handover_overdue',
  'sla.tracking_stalled',
  'handover.carrier_pickup_mismatch',
  // Flow 6 — Warehouse Putaway & Bin Override
  'putaway.plan_ready',
  'putaway.capacity_required',
  'putaway.bin_overridden',
  'putback.retargeted',
  // Flow 7 — Seller Inventory Withdrawal
  'withdrawal.created',
  'withdrawal.dispatched',
] as const;

export type OpsEventTopic = (typeof OPS_EVENT_TOPICS)[number];

export type OpsAudienceRole =
  | 'SELLER'
  | Extract<
      RealtimeRoleCode,
      | 'SELLER_OWNER'
      | 'WAREHOUSE_MANAGER'
      | 'WAREHOUSE_STAFF'
      | 'OPS_DISPATCHER'
    >;

export interface OpsTargetRule {
  readonly role: OpsAudienceRole;
  readonly targetPath?: string;
}

export interface OpsStaticTopicSpec {
  readonly category: RealtimeCategory;
  readonly severity: RealtimeSeverity;
  readonly eventKey: string;
  readonly resourceType: string;
  readonly resourceIdKeys: readonly string[];
  readonly syncAreas: readonly string[];
  readonly defaultTargetPath: string;
  readonly receiptPathBase?: string;
  readonly defaultStatus?: string;
  readonly targets: readonly OpsTargetRule[];
}

export interface ShipmentStatusRule {
  readonly severity: RealtimeSeverity;
  readonly eventKey: string;
  readonly targets: readonly OpsTargetRule[];
}

/**
 * Allowed terminal/exception shipment statuses for `shipment.status_changed`.
 * All intermediate carrier transit hops are intentionally excluded to suppress noise.
 */
export const SHIPMENT_STATUS_RULES: Readonly<
  Record<string, ShipmentStatusRule>
> = {
  DELIVERED: {
    severity: 'SUCCESS',
    eventKey: 'shipment_status_delivered',
    targets: [{ role: 'SELLER' }],
  },
  DELIVERY_FAILED: {
    severity: 'WARNING',
    eventKey: 'shipment_status_delivery_failed',
    targets: [{ role: 'SELLER' }],
  },
  RETURNING: {
    severity: 'WARNING',
    eventKey: 'shipment_status_returning',
    targets: [{ role: 'SELLER' }],
  },
  LOST: {
    severity: 'CRITICAL',
    eventKey: 'shipment_status_lost',
    targets: [{ role: 'SELLER' }, { role: 'OPS_DISPATCHER' }],
  },
};

export const RECEIPT_REVIEW_RULES: Readonly<
  Record<
    'APPROVE' | 'RETURN',
    {
      readonly severity: RealtimeSeverity;
      readonly eventKey: string;
      readonly targets: readonly OpsTargetRule[];
      readonly defaultTargetPath: string;
      readonly receiptPathBase?: string;
      readonly status: string;
    }
  >
> = {
  APPROVE: {
    severity: 'SUCCESS',
    eventKey: 'receipt_reviewed_approved',
    targets: [{ role: 'SELLER' }],
    defaultTargetPath: '/asns',
    status: 'APPROVED',
  },
  RETURN: {
    severity: 'CRITICAL',
    eventKey: 'receipt_reviewed_returned',
    targets: [{ role: 'WAREHOUSE_STAFF' }],
    defaultTargetPath: '/warehouse/inbound',
    receiptPathBase: '/warehouse/inbound/receipts',
    status: 'RETURNED',
  },
};

export const OPS_STATIC_TOPIC_SPECS: Readonly<
  Record<
    Exclude<
      OpsEventTopic,
      | 'receipt.reviewed'
      | 'shipment.status_changed'
      | 'shipment.seller_review_required'
    >,
    OpsStaticTopicSpec
  >
> = {
  // Flow 1 — Inbound
  'asn.submitted': {
    category: 'INBOUND',
    severity: 'INFO',
    eventKey: 'asn_submitted',
    resourceType: 'asn',
    resourceIdKeys: ['asnId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.INBOUND_ASN],
    defaultTargetPath: '/warehouse/inbound',
    defaultStatus: 'SUBMITTED',
    targets: [{ role: 'WAREHOUSE_MANAGER' }, { role: 'WAREHOUSE_STAFF' }],
  },
  'asn.cancelled': {
    category: 'INBOUND',
    severity: 'WARNING',
    eventKey: 'asn_cancelled',
    resourceType: 'asn',
    resourceIdKeys: ['asnId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.INBOUND_ASN],
    defaultTargetPath: '/warehouse/inbound',
    defaultStatus: 'CANCELLED',
    targets: [{ role: 'WAREHOUSE_MANAGER' }, { role: 'WAREHOUSE_STAFF' }],
  },
  'asn.arrived': {
    category: 'INBOUND',
    severity: 'INFO',
    eventKey: 'asn_arrived',
    resourceType: 'asn',
    resourceIdKeys: ['asnId', 'receiptId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.INBOUND_ASN, OPS_SYNC_AREAS.INBOUND_RECEIPT],
    defaultTargetPath: '/asns',
    defaultStatus: 'ARRIVED',
    targets: [{ role: 'SELLER' }],
  },
  'inbound.discrepancy.seller_notified': {
    category: 'INBOUND',
    severity: 'WARNING',
    eventKey: 'inbound_discrepancy_seller_notified',
    resourceType: 'receipt',
    resourceIdKeys: ['receiptId', 'discrepancyId', 'asnId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.INBOUND_RECEIPT],
    defaultTargetPath: '/asns',
    receiptPathBase: '/inbound/receipts',
    defaultStatus: 'DISCREPANCY',
    targets: [{ role: 'SELLER_OWNER' }, { role: 'WAREHOUSE_MANAGER' }],
  },
  'receipt.discrepancy_reported': {
    category: 'INBOUND',
    severity: 'WARNING',
    eventKey: 'receipt_discrepancy_reported',
    resourceType: 'receipt',
    resourceIdKeys: ['receiptId', 'discrepancyId', 'asnId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.INBOUND_RECEIPT],
    defaultTargetPath: '/asns',
    receiptPathBase: '/inbound/receipts',
    defaultStatus: 'DISCREPANCY',
    targets: [{ role: 'SELLER_OWNER' }, { role: 'WAREHOUSE_MANAGER' }],
  },
  'asn.received': {
    category: 'INBOUND',
    severity: 'SUCCESS',
    eventKey: 'asn_received',
    resourceType: 'asn',
    resourceIdKeys: ['asnId', 'receiptId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.INBOUND_ASN, OPS_SYNC_AREAS.INBOUND_RECEIPT],
    defaultTargetPath: '/asns',
    defaultStatus: 'RECEIVED',
    targets: [{ role: 'SELLER' }],
  },
  'putaway.completed': {
    category: 'INBOUND',
    severity: 'SUCCESS',
    eventKey: 'putaway_completed',
    resourceType: 'putaway',
    resourceIdKeys: ['putawayId', 'receiptId', 'asnId', 'id'],
    syncAreas: [
      OPS_SYNC_AREAS.INBOUND_PUTAWAY,
      OPS_SYNC_AREAS.INVENTORY_STOCKS,
    ],
    defaultTargetPath: '/inventory',
    defaultStatus: 'COMPLETED',
    targets: [{ role: 'SELLER' }],
  },

  // Flow 2 — Outbound Pipeline
  'pick.wave_ready': {
    category: 'OUTBOUND',
    severity: 'INFO',
    eventKey: 'pick_wave_ready',
    resourceType: 'pick_wave',
    resourceIdKeys: ['pickWaveId', 'waveId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.OUTBOUND_PICKING],
    defaultTargetPath: '/warehouse/picking',
    defaultStatus: 'READY',
    targets: [{ role: 'WAREHOUSE_STAFF' }],
  },
  'pick.short_reported': {
    category: 'OUTBOUND',
    severity: 'CRITICAL',
    eventKey: 'pick_short_reported',
    resourceType: 'pick_line',
    resourceIdKeys: ['pickLineId', 'shortageId', 'pickWaveId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.OUTBOUND_PICKING],
    defaultTargetPath: '/warehouse/picking',
    defaultStatus: 'PICK_SHORT',
    targets: [{ role: 'WAREHOUSE_MANAGER' }, { role: 'OPS_DISPATCHER' }],
  },
  'pick.short_replaced': {
    category: 'OUTBOUND',
    severity: 'INFO',
    eventKey: 'pick_short_replaced',
    resourceType: 'pick_line',
    resourceIdKeys: ['shortageId', 'pickLineId', 'pickWaveId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.OUTBOUND_PICKING],
    defaultTargetPath: '/warehouse/picking',
    defaultStatus: 'REPLACED',
    targets: [{ role: 'WAREHOUSE_STAFF' }],
  },
  'order.cancellation_requested': {
    category: 'ORDER',
    severity: 'CRITICAL',
    eventKey: 'order_cancellation_requested',
    resourceType: 'order',
    resourceIdKeys: ['orderId', 'fulfillmentOrderId', 'id'],
    syncAreas: [
      OPS_SYNC_AREAS.OUTBOUND_PICKING,
      OPS_SYNC_AREAS.OUTBOUND_PACKING,
      OPS_SYNC_AREAS.OUTBOUND_ORDERS,
    ],
    defaultTargetPath: '/warehouse/picking',
    defaultStatus: 'CANCELLATION_REQUESTED',
    targets: [{ role: 'WAREHOUSE_STAFF' }, { role: 'WAREHOUSE_MANAGER' }],
  },
  'order.picked_ready_for_packing': {
    category: 'OUTBOUND',
    severity: 'INFO',
    eventKey: 'order_picked_ready_for_packing',
    resourceType: 'fulfillment_order',
    resourceIdKeys: ['fulfillmentOrderId', 'orderId', 'id'],
    syncAreas: [
      OPS_SYNC_AREAS.OUTBOUND_PACKING,
      OPS_SYNC_AREAS.OUTBOUND_PICKING,
    ],
    defaultTargetPath: '/warehouse/packing',
    defaultStatus: 'READY_FOR_PACKING',
    targets: [{ role: 'WAREHOUSE_STAFF' }],
  },
  'shipment.label_ready': {
    category: 'OUTBOUND',
    severity: 'SUCCESS',
    eventKey: 'shipment_label_ready',
    resourceType: 'shipment',
    resourceIdKeys: ['shipmentId', 'fulfillmentOrderId', 'orderId', 'id'],
    syncAreas: [
      OPS_SYNC_AREAS.OUTBOUND_PACKING,
      OPS_SYNC_AREAS.OUTBOUND_HANDOVER,
    ],
    defaultTargetPath: '/warehouse/packing',
    defaultStatus: 'LABEL_READY',
    targets: [{ role: 'WAREHOUSE_STAFF' }],
  },
  'shipment.label_failed': {
    category: 'SHIPMENT',
    severity: 'CRITICAL',
    eventKey: 'shipment_label_failed',
    resourceType: 'shipment',
    resourceIdKeys: ['shipmentId', 'fulfillmentOrderId', 'orderId', 'id'],
    syncAreas: [
      OPS_SYNC_AREAS.OUTBOUND_PACKING,
      OPS_SYNC_AREAS.SHIPMENTS_TRACKING,
    ],
    defaultTargetPath: '/shipments',
    defaultStatus: 'LABEL_FAILED',
    targets: [{ role: 'OPS_DISPATCHER' }, { role: 'WAREHOUSE_MANAGER' }],
  },
  'parcel.handed_over': {
    category: 'OUTBOUND',
    severity: 'SUCCESS',
    eventKey: 'parcel_handed_over',
    resourceType: 'shipment',
    resourceIdKeys: ['shipmentId', 'orderId', 'fulfillmentOrderId', 'id'],
    syncAreas: [
      OPS_SYNC_AREAS.OUTBOUND_HANDOVER,
      OPS_SYNC_AREAS.OUTBOUND_ORDERS,
      OPS_SYNC_AREAS.SHIPMENTS_TRACKING,
    ],
    defaultTargetPath: '/orders',
    defaultStatus: 'HANDED_OVER',
    targets: [{ role: 'SELLER' }],
  },

  // Flow 3 — Shipment Tracking & Daily SLA (non-branching topics)
  'shipment.returned': {
    category: 'SHIPMENT',
    severity: 'WARNING',
    eventKey: 'shipment_returned',
    resourceType: 'shipment',
    resourceIdKeys: ['shipmentId', 'returnOrderId', 'orderId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.SHIPMENTS_TRACKING, OPS_SYNC_AREAS.RETURNS_LIST],
    defaultTargetPath: '/returns',
    defaultStatus: 'RETURNED',
    targets: [
      { role: 'SELLER', targetPath: '/returns' },
      { role: 'WAREHOUSE_MANAGER', targetPath: '/warehouse/returns' },
    ],
  },
  'sla.handover_overdue': {
    category: 'SHIPMENT',
    severity: 'CRITICAL',
    eventKey: 'sla_handover_overdue',
    resourceType: 'sla_exception',
    resourceIdKeys: ['exceptionId', 'shipmentId', 'fulfillmentOrderId', 'id'],
    syncAreas: [
      OPS_SYNC_AREAS.SLA_EXCEPTIONS,
      OPS_SYNC_AREAS.OUTBOUND_HANDOVER,
    ],
    defaultTargetPath: '/exceptions',
    defaultStatus: 'HANDOVER_OVERDUE',
    targets: [{ role: 'WAREHOUSE_MANAGER' }, { role: 'OPS_DISPATCHER' }],
  },
  'sla.tracking_stalled': {
    category: 'SHIPMENT',
    severity: 'WARNING',
    eventKey: 'sla_tracking_stalled',
    resourceType: 'sla_exception',
    resourceIdKeys: ['exceptionId', 'shipmentId', 'id'],
    syncAreas: [
      OPS_SYNC_AREAS.SLA_EXCEPTIONS,
      OPS_SYNC_AREAS.SHIPMENTS_TRACKING,
    ],
    defaultTargetPath: '/exceptions',
    defaultStatus: 'TRACKING_STALLED',
    targets: [{ role: 'OPS_DISPATCHER' }],
  },
  'handover.carrier_pickup_mismatch': {
    category: 'SHIPMENT',
    severity: 'CRITICAL',
    eventKey: 'handover_carrier_pickup_mismatch',
    resourceType: 'manifest',
    resourceIdKeys: ['manifestId', 'exceptionId', 'shipmentId', 'id'],
    syncAreas: [
      OPS_SYNC_AREAS.SLA_EXCEPTIONS,
      OPS_SYNC_AREAS.OUTBOUND_HANDOVER,
    ],
    defaultTargetPath: '/exceptions',
    defaultStatus: 'PICKUP_MISMATCH',
    targets: [{ role: 'OPS_DISPATCHER' }, { role: 'WAREHOUSE_MANAGER' }],
  },

  // Flow 6 — Warehouse Putaway & Bin Override
  'putaway.plan_ready': {
    category: 'INBOUND',
    severity: 'INFO',
    eventKey: 'putaway_plan_ready',
    resourceType: 'putaway_plan',
    resourceIdKeys: ['putawayId', 'planId', 'receiptId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.INBOUND_PUTAWAY],
    defaultTargetPath: '/warehouse/putaway',
    defaultStatus: 'PLAN_READY',
    targets: [{ role: 'WAREHOUSE_STAFF' }],
  },
  'putaway.capacity_required': {
    category: 'INBOUND',
    severity: 'WARNING',
    eventKey: 'putaway_capacity_required',
    resourceType: 'putaway_plan',
    resourceIdKeys: ['putawayId', 'planId', 'receiptId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.INBOUND_PUTAWAY],
    defaultTargetPath: '/warehouse/putaway',
    defaultStatus: 'CAPACITY_REQUIRED',
    targets: [{ role: 'WAREHOUSE_MANAGER' }],
  },
  'putaway.bin_overridden': {
    category: 'INBOUND',
    severity: 'INFO',
    eventKey: 'putaway_bin_overridden',
    resourceType: 'putaway_task',
    resourceIdKeys: ['putawayId', 'taskId', 'binId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.INBOUND_PUTAWAY],
    defaultTargetPath: '/warehouse/putaway',
    defaultStatus: 'BIN_OVERRIDDEN',
    targets: [{ role: 'WAREHOUSE_STAFF' }],
  },
  'putback.retargeted': {
    category: 'INBOUND',
    severity: 'INFO',
    eventKey: 'putback_retargeted',
    resourceType: 'putback_task',
    resourceIdKeys: ['putbackId', 'taskId', 'orderId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.INBOUND_PUTAWAY],
    defaultTargetPath: '/warehouse/putaway',
    defaultStatus: 'RETARGETED',
    targets: [{ role: 'WAREHOUSE_STAFF' }],
  },

  // Flow 7 — Seller Inventory Withdrawal
  'withdrawal.created': {
    category: 'INVENTORY',
    severity: 'INFO',
    eventKey: 'withdrawal_created',
    resourceType: 'withdrawal',
    resourceIdKeys: ['withdrawalId', 'orderId', 'id'],
    syncAreas: [OPS_SYNC_AREAS.INVENTORY_WITHDRAWALS],
    defaultTargetPath: '/warehouse/withdrawals',
    defaultStatus: 'CREATED',
    targets: [{ role: 'WAREHOUSE_MANAGER' }, { role: 'WAREHOUSE_STAFF' }],
  },
  'withdrawal.dispatched': {
    category: 'INVENTORY',
    severity: 'SUCCESS',
    eventKey: 'withdrawal_dispatched',
    resourceType: 'withdrawal',
    resourceIdKeys: ['withdrawalId', 'orderId', 'id'],
    syncAreas: [
      OPS_SYNC_AREAS.INVENTORY_WITHDRAWALS,
      OPS_SYNC_AREAS.INVENTORY_STOCKS,
    ],
    defaultTargetPath: '/inventory/withdrawals',
    defaultStatus: 'DISPATCHED',
    targets: [{ role: 'SELLER' }],
  },
};
