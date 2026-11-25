export const COMMERCIAL_REALTIME_TOPICS = {
  // Flow 4 — Daily Inventory
  STOCK_LOW: 'stock.low',
  INVENTORY_LOW_STOCK: 'inventory.low_stock',
  LOT_NEAR_EXPIRY: 'lot.near_expiry',

  // Flow 5 — Google Sheet Sync, Orders Exception, Webhook Exhaustion
  ORDERS_SHEET_SYNC_FAILED: 'orders.sheet_sync_failed',
  ORDER_ON_HOLD: 'order.on_hold',
  ORDER_BACKORDER: 'order.backorder',
  ORDER_EXCEPTION_CORRECTED: 'order.exception_corrected',
  WEBHOOK_ENDPOINT_EXHAUSTED: 'webhook.endpoint_exhausted',

  // Flow 8 — Carriers & Rates
  CARRIER_HEALTH_CHANGED: 'carrier.health_changed',
  RATE_COLLECTION_COMPLETED: 'rate.collection_completed',
  RATE_CHANGE_ALERT_CREATED: 'rate.change_alert_created',

  // Flow 9 — AI Forecast
  AI_FORECAST_COMPLETED: 'ai.forecast_completed',
  AI_FORECAST_FAILED: 'ai.forecast_failed',

  // Flow 10 — Commercial, SignNow, SePay, Invoices, Payouts
  COMMERCIAL_CUSTOM_INQUIRY_SUBMITTED: 'commercial.custom_inquiry_submitted',
  COMMERCIAL_CUSTOM_CONTRACT_OFFERED: 'commercial.custom_contract_offered',
  COMMERCIAL_SIGNING_REQUESTED: 'commercial.signing_requested',
  COMMERCIAL_CONTRACT_SIGNED: 'commercial.contract_signed',
  COMMERCIAL_SIGNING_DECLINED: 'commercial.signing_declined',
  COMMERCIAL_PAYMENT_POSTED: 'commercial.payment_posted',
  COMMERCIAL_BANK_RECEIPT_POSTED: 'commercial.bank_receipt_posted',
  COMMERCIAL_MOCK_PAYMENT_POSTED: 'commercial.mock_payment_posted',
  COMMERCIAL_SERVICE_ACTIVATED: 'commercial.service_activated',
  SEPAY_UNMATCHED_RECEIVED: 'sepay.unmatched_received',
  COMMERCIAL_PLAN_CHANGE_REQUESTED: 'commercial.plan_change_requested',
  COMMERCIAL_PLAN_CHANGE_SCHEDULED: 'commercial.plan_change_scheduled',
  COMMERCIAL_PLAN_CHANGE_REJECTED: 'commercial.plan_change_rejected',
  COMMERCIAL_PLAN_CHANGE_APPLIED: 'commercial.plan_change_applied',
  COMMERCIAL_SERVICE_STATUS_CHANGED: 'commercial.service_status_changed',
  TENANT_STATUS_CHANGED: 'tenant.status_changed',
  COMMERCIAL_CLOSURE_REQUESTED: 'commercial.closure_requested',
  COMMERCIAL_CONTRACT_CLOSED: 'commercial.contract_closed',
  INVOICE_ISSUED: 'invoice.issued',
  INVOICE_DUE_SOON: 'invoice.due_soon',
  PAYOUT_SENT: 'payout.sent',
  PAYOUT_CONFIRMED: 'payout.confirmed',
  PAYOUT_DISPUTED: 'payout.disputed',
  PAYOUT_LINE_DISPUTED: 'payout.line_disputed',
  PAYOUT_RESOLVED: 'payout.resolved',
  PAYOUT_REVIEWED: 'payout.reviewed',
  PAYOUT_APPROVED: 'payout.approved',
  PAYOUT_PAID: 'payout.paid',

  // Cross-Role — Returns
  RETURN_REQUESTED: 'return.requested',
  RETURN_REVERSE_REQUESTED: 'return.reverse_requested',
  RETURN_REVERSE_AUTHORIZED: 'return.reverse_authorized',
  RETURN_AUTHORIZED: 'return.authorized',
  RETURN_ARRIVED: 'return.arrived',
  RETURN_INSPECTED: 'return.inspected',
  RETURN_REVIEWED: 'return.reviewed',
  RETURN_RESTOCKED: 'return.restocked',

  // Cross-Role — Claims
  CLAIM_OPENED: 'claim.opened',
  CLAIM_EVIDENCE_SUBMITTED: 'claim.evidence_submitted',
  CLAIM_INVESTIGATED: 'claim.investigated',
  CLAIM_DECIDED: 'claim.decided',
  CLAIM_CREDIT_POSTED: 'claim.credit_posted',

  // Cross-Role — Cycle Counts
  COUNT_ASSIGNED: 'count.assigned',
  COUNT_OBSERVED: 'count.observed',
  COUNT_RECOUNT_REQUESTED: 'count.recount_requested',

  // Cross-Role — Disposals
  DISPOSAL_REQUESTED: 'disposal.requested',
  DISPOSAL_REVIEWED: 'disposal.reviewed',
  DISPOSAL_REVOKED: 'disposal.revoked',
  DISPOSAL_EXECUTED: 'disposal.executed',

  // Cross-Role — Recalls
  LOT_RECALLED: 'lot.recalled',
  RECALL_CUSTOMER_NOTIFICATION: 'recall.customer_notification',

  // Cross-Role — Warehouse Assignments
  PLATFORM_USER_WAREHOUSES_ASSIGNED: 'platform_user.warehouses_assigned',
} as const;

export type CommercialRealtimeTopic =
  (typeof COMMERCIAL_REALTIME_TOPICS)[keyof typeof COMMERCIAL_REALTIME_TOPICS];

export const COMMERCIAL_REALTIME_TOPIC_SET: ReadonlySet<string> =
  new Set<string>(Object.values(COMMERCIAL_REALTIME_TOPICS));

export const SYNC_AREAS = {
  AUTH_PROFILE: 'auth.profile',
  COMMERCIAL_ONBOARDING: 'commercial.onboarding',
  COMMERCIAL_BILLING: 'commercial.billing',
  COMMERCIAL_UNMATCHED: 'commercial.unmatched',
  INVENTORY_STOCKS: 'inventory.stocks',
  INVENTORY_EXPIRY: 'inventory.expiry',
  OUTBOUND_ORDERS: 'outbound.orders',
  OUTBOUND_PICKING: 'outbound.picking',
  RATES_COLLECTION: 'rates.collection',
  FORECAST_DEMAND: 'forecast.demand',
  RETURNS_LIST: 'returns.list',
  CLAIMS_DETAIL: 'claims.detail',
  COUNTS_LIST: 'counts.list',
  DISPOSALS_LIST: 'disposals.list',
  WAREHOUSES_ASSIGNMENTS: 'warehouses.assignments',
} as const;
