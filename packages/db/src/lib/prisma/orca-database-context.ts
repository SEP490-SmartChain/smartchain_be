import { ApplicationError } from '@orca/shared';

const ORCA_RESOURCES = [
  'report_options',
  'report_seller',
  'report_warehouse',
  'report_inventory',
  'report_carriers',
  'report_finance',
  'report_audit',
  'report_logs',
  'report_health',
  'identity',
  'catalog',
  'warehouse',
  'warehouse_status',
  'warehouse_layout',
  'warehouse_downtime',
  'bin_occupancy',
  'inventory',
  'stock_notification',
  'lot',
  'asn',
  'asn_arrival',
  'asn_count',
  'asn_evidence',
  'receipt_ai',
  'asn_qc',
  'asn_discrepancy',
  'asn_review',
  'asn_notification',
  'seller_notification',
  'putaway',
  'execution',
  'execution_internal',
  'count_internal',
  'count_adjustment',
  'returns',
  'return_receipt',
  'return_qc',
  'return_review',
  'trace',
  'recall',
  'disposition',
  'claim',
  'claim_options',
  'claim_investigation',
  'claim_decision',
  'claim_evidence',
  'claim_evidence_task',
  'contract',
  'finance',
  'demo_payment',
  'payout_review',
  'cash_withdrawal',
  'statement_review',
  'tariff',
  'carrier',
  'carrier_purchase',
  'rule',
  'orders',
  'order_policy',
  'order_cancel',
  'packing',
  'handover',
  'withdrawal',
  'shipment',
  'integration_health',
  'reconciliation',
  'in_app_notification',
  'outbox',
  'exception',
  'freight_quote',
  'ai',
] as const;

export type OrcaDatabaseAction =
  `${(typeof ORCA_RESOURCES)[number]}.${'read' | 'create' | 'update' | 'delete'}`;

/** Supplied only after server authentication and action authorization. */
export type OrcaDatabaseContext = {
  readonly action: OrcaDatabaseAction;
  readonly warehouseId?: string;
} & (
  | {
      readonly actorScope: 'TENANT';
      readonly sellerUserId: string;
      readonly platformUserId?: never;
      readonly tenantId: string;
    }
  | {
      readonly actorScope: 'PLATFORM';
      readonly platformUserId: string;
      readonly sellerUserId?: never;
      readonly tenantId?: string;
    }
);

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPERATIONS = new Set(['read', 'create', 'update', 'delete']);
const RESOURCES: ReadonlySet<string> = new Set(ORCA_RESOURCES);

export function validateOrcaDatabaseContext(
  context: OrcaDatabaseContext,
): void {
  const [resource, operation, extra] =
    typeof context.action === 'string' ? context.action.split('.') : [];
  const hasValidAction =
    resource !== undefined &&
    RESOURCES.has(resource) &&
    operation !== undefined &&
    OPERATIONS.has(operation) &&
    extra === undefined;
  const hasValidActor =
    (context.actorScope === 'TENANT' &&
      isUuid(context.sellerUserId) &&
      isUuid(context.tenantId) &&
      context.platformUserId === undefined) ||
    (context.actorScope === 'PLATFORM' &&
      isUuid(context.platformUserId) &&
      context.sellerUserId === undefined);

  if (
    !hasValidAction ||
    !hasValidActor ||
    (context.tenantId !== undefined && !isUuid(context.tenantId)) ||
    (context.warehouseId !== undefined && !isUuid(context.warehouseId))
  ) {
    throw new ApplicationError({
      category: 'AUTHORIZATION',
      code: 'DB.INVALID_ORCA_CONTEXT',
      message: 'A valid authenticated ORCA database context is required.',
      messageKey: 'common.forbidden',
    });
  }
}

function isUuid(value: unknown): boolean {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}
