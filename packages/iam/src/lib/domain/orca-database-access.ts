import type { OrcaDatabaseAction, OrcaDatabaseContext } from '@orca/db';

import { accountSuspended, forbidden } from './auth.errors';
import {
  ALL_WAREHOUSE_ROLES,
  decideRoles,
  type AuthzDecision,
  type AuthzPrincipal,
  type AuthzResource,
} from './authz';
import { ORCA_ROLES, type AuthRole } from './auth.types';

interface DatabaseActionGrant {
  readonly roles: readonly AuthRole[];
  readonly requiresWarehouse?: boolean;
}

/** UC-18–29,45–47,103,148–150; SQL resource policy remains the final row gate. */
const DATABASE_ACTION_GRANTS: Readonly<
  Partial<Record<OrcaDatabaseAction, DatabaseActionGrant>>
> = {
  'exception.read': {
    roles: ['OPS_DISPATCHER', 'WAREHOUSE_MANAGER', 'ORCA_ADMIN'],
  },
  'exception.update': { roles: ['OPS_DISPATCHER'] },
  // SS-1314: Ops requests are scoped to the selected, currently assigned warehouse.
  // Seller Owner tenant scope and Accountant/Admin global reads keep their existing reach.
  'claim.read': {
    roles: ['SELLER_OWNER', 'OPS_DISPATCHER', 'ORCA_ACCOUNTANT', 'ORCA_ADMIN'],
    requiresWarehouse: true,
  },
  'claim.create': {
    roles: ['SELLER_OWNER', 'OPS_DISPATCHER'],
    requiresWarehouse: true,
  },
  'claim_options.read': {
    roles: ['SELLER_OWNER', 'OPS_DISPATCHER'],
    requiresWarehouse: true,
  },
  'claim_investigation.update': {
    roles: ['OPS_DISPATCHER'],
    requiresWarehouse: true,
  },
  'claim_decision.update': { roles: ['ORCA_ACCOUNTANT'] },
  'claim_evidence.read': {
    roles: ['SELLER_OWNER', 'OPS_DISPATCHER', 'ORCA_ACCOUNTANT', 'ORCA_ADMIN'],
    requiresWarehouse: true,
  },
  'claim_evidence.create': {
    roles: ['SELLER_OWNER', 'OPS_DISPATCHER'],
    requiresWarehouse: true,
  },
  'claim_evidence.update': {
    roles: ['SELLER_OWNER', 'OPS_DISPATCHER'],
    requiresWarehouse: true,
  },
  'claim_evidence.delete': {
    roles: ['SELLER_OWNER', 'OPS_DISPATCHER'],
    requiresWarehouse: true,
  },
  'claim_evidence_task.read': {
    roles: ['WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'claim_evidence_task.create': {
    roles: ['WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'claim_evidence_task.update': {
    roles: ['WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  // SS-1134/1307/1139, UC-60–63 and UC-105–110. Scope and lifecycle are rechecked in SQL.
  'returns.read': {
    roles: [
      'SELLER_OWNER',
      'OPS_DISPATCHER',
      'WAREHOUSE_MANAGER',
      'WAREHOUSE_STAFF',
    ],
    requiresWarehouse: true,
  },
  'returns.create': {
    roles: ['SELLER_OWNER', 'OPS_DISPATCHER'],
    requiresWarehouse: true,
  },
  // Ops authorizes requests; a seller may only cancel its own unreceived request.
  // Route and service roles, plus the lifecycle guard, narrow each path.
  'returns.update': {
    roles: ['OPS_DISPATCHER', 'SELLER_OWNER'],
    requiresWarehouse: true,
  },
  'return_receipt.update': {
    roles: ['WAREHOUSE_STAFF'],
    requiresWarehouse: true,
  },
  'return_qc.update': { roles: ['WAREHOUSE_STAFF'], requiresWarehouse: true },
  'return_review.update': {
    roles: ['WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'trace.read': {
    roles: ['OPS_DISPATCHER', 'WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'recall.update': { roles: ['OPS_DISPATCHER'], requiresWarehouse: true },
  // SS-1029 / UC-147–154: read-only projections, never operational writes.
  'report_options.read': {
    roles: [
      'SELLER_OWNER',
      'SELLER_STAFF',
      'WAREHOUSE_MANAGER',
      'OPS_DISPATCHER',
      'ORCA_ADMIN',
      'ORCA_ACCOUNTANT',
    ],
  },
  'report_seller.read': { roles: ['SELLER_OWNER', 'SELLER_STAFF'] },
  'report_inventory.read': {
    roles: ['SELLER_OWNER', 'WAREHOUSE_MANAGER'],
    // Query warehouse is bound by the service; SQL additionally requires it for Manager.
  },
  'report_warehouse.read': {
    roles: ['WAREHOUSE_MANAGER', 'OPS_DISPATCHER'],
    requiresWarehouse: true,
  },
  'report_carriers.read': {
    roles: ['ORCA_ADMIN', 'OPS_DISPATCHER'],
    requiresWarehouse: true,
  },
  'report_finance.read': { roles: ['ORCA_ADMIN', 'ORCA_ACCOUNTANT'] },
  'report_audit.read': { roles: ['ORCA_ADMIN'] },
  'report_logs.read': {
    roles: ['ORCA_ADMIN', 'WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'report_health.read': { roles: ['ORCA_ADMIN', 'OPS_DISPATCHER'] },
  // SS-990 / UC-08, UC-122/124/127. State-specific actions are narrowed by use cases.
  'contract.read': { roles: ['SELLER_OWNER', 'ORCA_ADMIN', 'ORCA_ACCOUNTANT'] },
  'contract.create': { roles: ['SELLER_OWNER', 'ORCA_ADMIN'] },
  'contract.update': { roles: ['SELLER_OWNER', 'ORCA_ADMIN'] },
  'tariff.read': { roles: ['SELLER_OWNER', 'ORCA_ADMIN', 'ORCA_ACCOUNTANT'] },
  'tariff.create': { roles: ['ORCA_ADMIN'] },
  'tariff.update': { roles: ['ORCA_ADMIN'] },
  'finance.read': { roles: ['SELLER_OWNER', 'ORCA_ADMIN', 'ORCA_ACCOUNTANT'] },
  // Explicit demo-only use case; the service also enforces environment and contract state.
  'demo_payment.create': { roles: ['SELLER_OWNER'] },
  'finance.create': { roles: ['ORCA_ACCOUNTANT'] },
  'finance.update': { roles: ['ORCA_ACCOUNTANT'] },
  // SS-1288 / UC-137–141: carrier settlement batches are the Accountant's work. Admin read of the
  // screen matrix is not exposed by these endpoints; the SQL functions also require the Accountant.
  'reconciliation.read': { roles: ['ORCA_ACCOUNTANT'] },
  'reconciliation.create': { roles: ['ORCA_ACCOUNTANT'] },
  'reconciliation.update': { roles: ['ORCA_ACCOUNTANT'] },
  // SS-1012 / UC-131–132: Owner review never grants financial posting.
  'seller_notification.read': { roles: ['SELLER_OWNER'] },
  'seller_notification.create': { roles: ['SELLER_OWNER'] },
  'seller_notification.update': { roles: ['SELLER_OWNER'] },
  'statement_review.update': { roles: ['SELLER_OWNER'] },
  'payout_review.create': { roles: ['SELLER_OWNER'] },
  'cash_withdrawal.create': { roles: ['SELLER_OWNER'] },
  // UC-66/67: Owner intake; seller screen read is scoped and field-projected.
  'orders.create': { roles: ['SELLER_OWNER'] },
  'orders.update': { roles: ['SELLER_OWNER'] },
  'order_policy.read': { roles: ['SELLER_OWNER'] },
  'order_policy.update': { roles: ['SELLER_OWNER'] },
  'order_cancel.read': { roles: ['SELLER_OWNER', 'OPS_DISPATCHER'] },
  'order_cancel.create': { roles: ['SELLER_OWNER', 'OPS_DISPATCHER'] },
  'packing.read': {
    roles: ['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'],
    requiresWarehouse: true,
  },
  'packing.create': { roles: ['WAREHOUSE_STAFF'], requiresWarehouse: true },
  'handover.read': {
    roles: ['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'],
    requiresWarehouse: true,
  },
  'handover.create': {
    roles: ['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'],
    requiresWarehouse: true,
  },
  'handover.update': { roles: ['WAREHOUSE_STAFF'], requiresWarehouse: true },
  'withdrawal.create': { roles: ['SELLER_OWNER'] },
  'withdrawal.update': { roles: ['SELLER_OWNER'] },
  'orders.read': { roles: ['SELLER_OWNER', 'SELLER_STAFF'] },
  'freight_quote.read': { roles: ['SELLER_OWNER'] },
  'catalog.read': { roles: ['SELLER_OWNER'] },
  'catalog.update': { roles: ['SELLER_OWNER'] },
  // UC-46 and UC-47 further narrow this union at their respective endpoints.
  // Query warehouse IDs are validated by the inventory service and SQL policy.
  'inventory.read': {
    roles: [
      'SELLER_OWNER',
      'SELLER_STAFF',
      'OPS_DISPATCHER',
      'WAREHOUSE_MANAGER',
    ],
  },
  'stock_notification.read': {
    roles: ['SELLER_OWNER', 'OPS_DISPATCHER'],
    requiresWarehouse: true,
  },
  'stock_notification.create': {
    roles: ['SELLER_OWNER', 'OPS_DISPATCHER'],
    requiresWarehouse: true,
  },
  'stock_notification.update': {
    roles: ['SELLER_OWNER', 'OPS_DISPATCHER'],
    requiresWarehouse: true,
  },
  'warehouse.read': {
    roles: [
      'SELLER_OWNER',
      'SELLER_STAFF',
      'ORCA_ADMIN',
      'OPS_DISPATCHER',
      'WAREHOUSE_MANAGER',
      'WAREHOUSE_STAFF',
    ],
  },
  'warehouse.create': { roles: ['ORCA_ADMIN'] },
  'warehouse.update': { roles: ['WAREHOUSE_MANAGER'], requiresWarehouse: true },
  'warehouse_status.read': {
    roles: ['ORCA_ADMIN', 'WAREHOUSE_MANAGER', 'OPS_DISPATCHER'],
  },
  'warehouse_status.update': { roles: ['ORCA_ADMIN'], requiresWarehouse: true },
  'warehouse_layout.read': {
    roles: ['ORCA_ADMIN', 'WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'warehouse_layout.create': {
    roles: ['WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'warehouse_layout.update': {
    roles: ['WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'warehouse_downtime.read': {
    roles: ['ORCA_ADMIN', 'WAREHOUSE_MANAGER', 'OPS_DISPATCHER'],
    requiresWarehouse: true,
  },
  'warehouse_downtime.create': {
    roles: ['WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  // UC-31–36: sellers own the ASN lifecycle; assigned warehouse roles may read it.
  'asn.read': {
    roles: [
      'SELLER_OWNER',
      'SELLER_STAFF',
      'ORCA_ADMIN',
      'OPS_DISPATCHER',
      'WAREHOUSE_MANAGER',
      'WAREHOUSE_STAFF',
    ],
    requiresWarehouse: true,
  },
  // UC-99–101 shipment metadata: sellers see their own; warehouse/ops by assignment.
  // Purchase cost, credentials and recipient PII are always projected out by the dispatch read
  // model; COD and seller freight are projected only for SHIPMENT_AMOUNT_ROLES.
  'shipment.read': {
    roles: [
      'SELLER_OWNER',
      'SELLER_STAFF',
      'ORCA_ADMIN',
      'OPS_DISPATCHER',
      'WAREHOUSE_MANAGER',
    ],
  },
  // UC-101 owner-approved 20/10/2026: only Ops Dispatcher and Admin request waybill cancellation.
  // The SQL function re-checks role, warehouse assignment and the not-handed-over precondition.
  'shipment.update': { roles: ['ORCA_ADMIN', 'OPS_DISPATCHER'] },
  // UC-154 carrier breaker/health view for platform operators only.
  'integration_health.read': { roles: ['ORCA_ADMIN', 'OPS_DISPATCHER'] },
  'asn.create': { roles: ['SELLER_OWNER', 'SELLER_STAFF'] },
  'asn.update': { roles: ['SELLER_OWNER', 'SELLER_STAFF'] },
  'asn.delete': { roles: ['SELLER_OWNER', 'SELLER_STAFF'] },
  // UC-37 is a Staff operation; Manager discrepancy approval remains separate.
  'asn_arrival.create': { roles: ['WAREHOUSE_STAFF'], requiresWarehouse: true },
  // SS-1072 / FU-21: the receiving route permits only reviewed physical receipt posting.
  'putaway.read': {
    roles: ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'putaway.create': {
    roles: ['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'],
    requiresWarehouse: true,
  },
  'putaway.update': {
    roles: ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'count_internal.read': {
    roles: ['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'],
    requiresWarehouse: true,
  },
  // UC-57: only the warehouse Manager opens a plan and takes its snapshot.
  'count_internal.create': {
    roles: ['WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  // UC-58: Staff submit blind observations; the Manager reviews and resnapshots.
  'count_internal.update': {
    roles: ['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'],
    requiresWarehouse: true,
  },
  // UC-59: posting COUNT_ADJUST is a narrow Manager authority, never generic inventory.update.
  'count_adjustment.create': {
    roles: ['WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'disposition.read': {
    roles: ['SELLER_OWNER', 'WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'],
  },
  'disposition.create': { roles: ['SELLER_OWNER'] },
  'disposition.update': { roles: ['SELLER_OWNER', 'WAREHOUSE_MANAGER'] },
  'inventory.update': { roles: ['WAREHOUSE_STAFF'], requiresWarehouse: true },
  'execution.read': {
    roles: ['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'],
    requiresWarehouse: true,
  },
  'execution.create': { roles: ['WAREHOUSE_MANAGER'], requiresWarehouse: true },
  'execution.update': { roles: ['WAREHOUSE_MANAGER'], requiresWarehouse: true },
  'asn_review.read': {
    roles: ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'asn_review.create': {
    roles: ['WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'],
    requiresWarehouse: true,
  },
  'asn_review.update': {
    roles: ['WAREHOUSE_STAFF'],
    requiresWarehouse: true,
  },
  // UC-41 / SS-1073: the Owner's edge workflow only claims delivery, never receiving effects.
  'asn_notification.read': { roles: ['SELLER_OWNER'] },
  'asn_notification.update': { roles: ['SELLER_OWNER'] },
  'asn_discrepancy.read': {
    roles: ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'asn_discrepancy.create': {
    roles: ['WAREHOUSE_STAFF'],
    requiresWarehouse: true,
  },
  'asn_qc.read': {
    roles: ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'asn_qc.create': { roles: ['WAREHOUSE_STAFF'], requiresWarehouse: true },
  'asn_count.create': { roles: ['WAREHOUSE_STAFF'], requiresWarehouse: true },
  // UC-158: packaging assistance only; never generic AI/assistant authority.
  'receipt_ai.read': { roles: ['WAREHOUSE_STAFF'], requiresWarehouse: true },
  'receipt_ai.create': { roles: ['WAREHOUSE_STAFF'], requiresWarehouse: true },
  'receipt_ai.update': { roles: ['WAREHOUSE_STAFF'], requiresWarehouse: true },
  'asn_evidence.read': {
    roles: ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'],
    requiresWarehouse: true,
  },
  'asn_evidence.create': {
    roles: ['WAREHOUSE_STAFF'],
    requiresWarehouse: true,
  },
  'asn_evidence.update': {
    roles: ['WAREHOUSE_STAFF'],
    requiresWarehouse: true,
  },
  'in_app_notification.read': {
    roles: [
      'ORCA_ADMIN',
      'OPS_DISPATCHER',
      'WAREHOUSE_MANAGER',
      'WAREHOUSE_STAFF',
      'ORCA_ACCOUNTANT',
      'SELLER_OWNER',
      'SELLER_STAFF',
    ],
  },
  'in_app_notification.update': {
    roles: [
      'ORCA_ADMIN',
      'OPS_DISPATCHER',
      'WAREHOUSE_MANAGER',
      'WAREHOUSE_STAFF',
      'ORCA_ACCOUNTANT',
      'SELLER_OWNER',
      'SELLER_STAFF',
    ],
  },
};

/**
 * Field projection inside `shipment.read`: roles that may see shipment COD and seller freight.
 * Seller Staff (no finance) and warehouse roles (no COD, UC boundary) never receive the amounts.
 * Every role here must also hold `shipment.read`; the FE mirrors this list in accessPolicy.ts.
 */
export const SHIPMENT_AMOUNT_ROLES: readonly AuthRole[] = [
  'ORCA_ADMIN',
  'OPS_DISPATCHER',
  'SELLER_OWNER',
];

export function canReadShipmentAmounts(
  actor: Pick<AuthzPrincipal, 'roles'>,
): boolean {
  return actor.roles.some((role) => SHIPMENT_AMOUNT_ROLES.includes(role));
}

export function decideOrcaDatabaseAction(
  actor: AuthzPrincipal & { readonly sellerStatus?: 'ACTIVE' | 'SUSPENDED' },
  action: OrcaDatabaseAction,
  resource: AuthzResource = {},
): AuthzDecision {
  if (
    actor.roles.some(
      (role) => !(ORCA_ROLES as readonly string[]).includes(role),
    )
  )
    return { allowed: false, reason: 'unknown-role' };
  const validPrincipal = decideRoles(actor, actor.roles);
  if (!validPrincipal.allowed) return validPrincipal;
  const grant = DATABASE_ACTION_GRANTS[action];
  if (!grant) return { allowed: false, reason: 'unknown-action' };
  const grantedRoles = actor.roles.filter((role) => grant.roles.includes(role));
  if (grantedRoles.length === 0)
    return { allowed: false, reason: 'role-not-granted' };
  if (actor.actorScope === 'TENANT') {
    if (resource.tenantId != null && resource.tenantId !== actor.tenantId)
      return { allowed: false, reason: 'resource-out-of-scope' };
    if (
      action === 'identity.update' &&
      !grantedRoles.includes('SELLER_OWNER') &&
      resource.ownerUserId !== actor.userId
    )
      return { allowed: false, reason: 'resource-out-of-scope' };
    return { allowed: true };
  }
  const reachesEveryWarehouse = grantedRoles.some((role) =>
    ALL_WAREHOUSE_ROLES.includes(role),
  );
  if (!reachesEveryWarehouse) {
    if (grant.requiresWarehouse && !resource.warehouseId)
      return { allowed: false, reason: 'resource-out-of-scope' };
    if (resource.warehouseId != null) {
      if (!actor.warehouseIds?.includes(resource.warehouseId))
        return { allowed: false, reason: 'resource-out-of-scope' };
    } else if (!actor.warehouseIds?.length) {
      return { allowed: false, reason: 'resource-out-of-scope' };
    }
  }
  return { allowed: true };
}

/** The actor is server-authenticated; resource IDs are filters, never grants. */
export function orcaDatabaseContext(
  actor: AuthzPrincipal & { readonly sellerStatus?: 'ACTIVE' | 'SUSPENDED' },
  action: OrcaDatabaseAction,
  resource: AuthzResource = {},
): OrcaDatabaseContext {
  if (!decideOrcaDatabaseAction(actor, action, resource).allowed)
    throw forbidden();
  if (
    actor.sellerStatus === 'SUSPENDED' &&
    (action === 'orders.create' ||
      action === 'asn.create' ||
      action === 'freight_quote.read')
  )
    throw accountSuspended();
  const warehouse =
    resource.warehouseId == null ? {} : { warehouseId: resource.warehouseId };
  if (actor.actorScope === 'TENANT') {
    if (actor.tenantId === null) throw forbidden();
    return {
      actorScope: 'TENANT',
      sellerUserId: actor.userId,
      tenantId: actor.tenantId,
      action,
      ...warehouse,
    };
  }
  return {
    actorScope: 'PLATFORM',
    platformUserId: actor.userId,
    action,
    ...warehouse,
    ...(resource.tenantId == null ? {} : { tenantId: resource.tenantId }),
  };
}
