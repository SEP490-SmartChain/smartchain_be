import {
  ACTOR_SCOPES,
  AUTH_ROLES,
  actorScopeOf,
  type ActorScope,
  type AuthRole,
} from './auth.types';

/**
 * Central server-side authorization policy.
 *
 * The action catalog is a 1:1 transcription of the approved §2 core-auth table
 * of `auth-refactor/proposed-permission-matrix.md` v2 (26 actions × 7 ORCA
 * roles). Every cell that is not explicitly granted here is a deny: unknown
 * action, unknown role, missing scope and out-of-scope resource all fail
 * closed. A TENANT principal can never satisfy a PLATFORM action and vice
 * versa, and the all-warehouse roles keep only the grants the table gives
 * them (all-warehouse ≠ all-permissions).
 */

export const AUTHZ_SCOPES = ['PLATFORM', 'TENANT'] as const;
export type AuthzScope = (typeof AUTHZ_SCOPES)[number];

/** `A` = approval/config · `W` = operational write · `read` = scoped read. */
export const GRANT_LEVELS = ['A', 'W', 'read'] as const;
export type GrantLevel = (typeof GRANT_LEVELS)[number];

export interface AuthzActionDefinition {
  readonly scope: AuthzScope;
  readonly grants: Readonly<Partial<Record<AuthRole, GrantLevel>>>;
}

export const AUTHZ_ACTIONS = {
  // §2 #1–#11 — platform/seller identity management.
  'role.assign': { scope: 'PLATFORM', grants: { ORCA_ADMIN: 'A' } },
  'role.assign.seller': { scope: 'TENANT', grants: { SELLER_OWNER: 'A' } },
  'warehouse.assign': { scope: 'PLATFORM', grants: { ORCA_ADMIN: 'A' } },
  'staff.invite': { scope: 'PLATFORM', grants: { ORCA_ADMIN: 'A' } },
  'staff.invite.seller': { scope: 'TENANT', grants: { SELLER_OWNER: 'A' } },
  'staff.read': {
    scope: 'PLATFORM',
    grants: { ORCA_ADMIN: 'A', WAREHOUSE_MANAGER: 'read' },
  },
  'staff.read.seller': { scope: 'TENANT', grants: { SELLER_OWNER: 'A' } },
  'staff.lock': { scope: 'PLATFORM', grants: { ORCA_ADMIN: 'A' } },
  'staff.lock.seller': { scope: 'TENANT', grants: { SELLER_OWNER: 'A' } },
  'seller.suspend': { scope: 'PLATFORM', grants: { ORCA_ADMIN: 'A' } },
  'seller.reactivate': { scope: 'PLATFORM', grants: { ORCA_ADMIN: 'A' } },
  // §2 #12–#16 — commercial contract, audit and routing rules.
  'contract.approve': {
    scope: 'PLATFORM',
    grants: { ORCA_ADMIN: 'A', ORCA_ACCOUNTANT: 'A' },
  },
  'contract.read': {
    scope: 'TENANT',
    grants: { SELLER_OWNER: 'read', SELLER_STAFF: 'read' },
  },
  'audit.read': {
    scope: 'PLATFORM',
    grants: {
      ORCA_ADMIN: 'A',
      OPS_DISPATCHER: 'read',
      WAREHOUSE_MANAGER: 'read',
      ORCA_ACCOUNTANT: 'read',
    },
  },
  'audit.read.seller': { scope: 'TENANT', grants: { SELLER_OWNER: 'read' } },
  'routing.rule.set': {
    scope: 'PLATFORM',
    grants: { ORCA_ADMIN: 'A', OPS_DISPATCHER: 'A' },
  },
  // §2 #17–#22 — financial ledger, invoices, payouts.
  'invoice.read': {
    scope: 'PLATFORM',
    grants: { ORCA_ADMIN: 'read', ORCA_ACCOUNTANT: 'A' },
  },
  'invoice.read.own': { scope: 'TENANT', grants: { SELLER_OWNER: 'read' } },
  'invoice.issue': { scope: 'PLATFORM', grants: { ORCA_ACCOUNTANT: 'A' } },
  'ledger.read': {
    scope: 'PLATFORM',
    grants: { ORCA_ADMIN: 'read', ORCA_ACCOUNTANT: 'A' },
  },
  'ledger.read.own': { scope: 'TENANT', grants: { SELLER_OWNER: 'read' } },
  'payout.approve': { scope: 'PLATFORM', grants: { ORCA_ACCOUNTANT: 'A' } },
  // §2 #23–#24 — COD split: seller reads its own value, accountant reconciles.
  'cod.view.own': { scope: 'TENANT', grants: { SELLER_OWNER: 'read' } },
  'cod.reconcile': { scope: 'PLATFORM', grants: { ORCA_ACCOUNTANT: 'A' } },
  // §2 #25–#26 — API keys.
  'apikey.manage': { scope: 'TENANT', grants: { SELLER_OWNER: 'W' } },
  // §2 #26 declares scope `PLATFORM` while granting only `SELLER_OWNER` (a
  // TENANT role). The two cells are mutually inconsistent under the
  // "TENANT never satisfies PLATFORM" invariant, so this is transcribed
  // verbatim and therefore denies every principal until the row is corrected.
  'apikey.read': { scope: 'PLATFORM', grants: { SELLER_OWNER: 'W' } },
} as const satisfies Readonly<Record<string, AuthzActionDefinition>>;

export type AuthzAction = keyof typeof AUTHZ_ACTIONS;

export function authzActionDefinition(
  action: string,
): AuthzActionDefinition | undefined {
  return (AUTHZ_ACTIONS as Record<string, AuthzActionDefinition | undefined>)[
    action
  ];
}

export const ROLE_ACTOR_SCOPES: Readonly<Record<AuthRole, ActorScope>> = {
  SUPER_ADMIN: 'PLATFORM',
  TENANT_ADMIN: 'TENANT',
  DISPATCHER: 'TENANT',
  ACCOUNTANT: 'TENANT',
  ORCA_ADMIN: 'PLATFORM',
  OPS_DISPATCHER: 'PLATFORM',
  WAREHOUSE_MANAGER: 'PLATFORM',
  WAREHOUSE_STAFF: 'PLATFORM',
  ORCA_ACCOUNTANT: 'PLATFORM',
  SELLER_OWNER: 'TENANT',
  SELLER_STAFF: 'TENANT',
};

export const PLATFORM_ROLES: readonly AuthRole[] = AUTH_ROLES.filter(
  (role) => ROLE_ACTOR_SCOPES[role] === 'PLATFORM',
);
export const TENANT_ROLES: readonly AuthRole[] = AUTH_ROLES.filter(
  (role) => ROLE_ACTOR_SCOPES[role] === 'TENANT',
);

export function roleScopeOf(role: string): ActorScope | undefined {
  return (
    ROLE_ACTOR_SCOPES as Readonly<Record<string, ActorScope | undefined>>
  )[role];
}
export function isPlatformRole(role: string): boolean {
  return roleScopeOf(role) === 'PLATFORM';
}
export function isTenantRole(role: string): boolean {
  return roleScopeOf(role) === 'TENANT';
}

/** Contract §3: these roles reach every warehouse by role, not by assignment. */
export const ALL_WAREHOUSE_ROLES: readonly AuthRole[] = [
  'ORCA_ADMIN',
  'ORCA_ACCOUNTANT',
];

/**
 * Defense in depth: warehouse staff must never satisfy a financial, COD,
 * invoice or API-key action even if a route forgets to annotate it.
 */
export const WAREHOUSE_STAFF_DENIED_ACTIONS: readonly AuthzAction[] = [
  'invoice.read',
  'invoice.read.own',
  'invoice.issue',
  'ledger.read',
  'ledger.read.own',
  'payout.approve',
  'cod.view.own',
  'cod.reconcile',
  'apikey.manage',
  'apikey.read',
];

/**
 * Capability to manage another member of the same tenant workspace.
 * The approved §2 matrix has no `staff.update` action, so this stays on the
 * tenant staff-management column: `SELLER_OWNER` (approved) plus the legacy
 * `TENANT_ADMIN` code it replaces at cutover (`CONTRACT-v0.2.md` §9).
 */
export const TENANT_STAFF_MANAGER_ROLES: readonly AuthRole[] = [
  'TENANT_ADMIN',
  'SELLER_OWNER',
];

/**
 * Workspace-logo upload/read capability. The approved §2 matrix has no
 * workspace-settings action, so this keeps the current tenant behavior
 * (`TENANT_ADMIN` only) instead of inventing a new action. Needs an official
 * `workspace.settings` action before the legacy role is removed (AUTH-P2-05 R1).
 */
export const TENANT_WORKSPACE_ADMIN_ROLES: readonly AuthRole[] = [
  'TENANT_ADMIN',
];

/**
 * Reconciliation-file upload capability. §2 has no TENANT-scoped reconciliation
 * action (`cod.reconcile` is PLATFORM/`ORCA_ACCOUNTANT`), so this keeps the
 * current tenant behavior (`TENANT_ADMIN` or `ACCOUNTANT`) instead of guessing
 * an action. Needs an official action before cutover (AUTH-P2-05 R2).
 */
export const TENANT_RECONCILIATION_ROLES: readonly AuthRole[] = [
  'TENANT_ADMIN',
  'ACCOUNTANT',
];

export interface AuthzPrincipal {
  readonly userId: string;
  readonly tenantId: string | null;
  readonly actorScope: ActorScope;
  readonly roles: readonly AuthRole[];
  readonly permissions: readonly string[];
  /** Current warehouse assignments, read from the DB per request (D5). */
  readonly warehouseIds?: readonly string[];
}

export interface AuthzResource {
  /** Target tenant for TENANT actions; must equal the principal tenant. */
  readonly tenantId?: string | null;
  /** Target account for self/own actions; must equal the principal user. */
  readonly ownerUserId?: string | null;
  /** Target warehouse for warehouse-scoped PLATFORM actions. */
  readonly warehouseId?: string | null;
}

export type AuthzDenyReason =
  | 'unknown-action'
  | 'unknown-role'
  | 'missing-scope'
  | 'scope-mismatch'
  | 'role-not-granted'
  | 'resource-out-of-scope'
  | 'warehouse-staff-forbidden';

export type AuthzDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: AuthzDenyReason };

const ALLOW: AuthzDecision = { allowed: true };
function deny(reason: AuthzDenyReason): AuthzDecision {
  return { allowed: false, reason };
}
function isKnownScope(scope: string): scope is ActorScope {
  return (ACTOR_SCOPES as readonly string[]).includes(scope);
}
function hasAllWarehouseGrant(activeRoles: readonly AuthRole[]): boolean {
  return activeRoles.some((role) => ALL_WAREHOUSE_ROLES.includes(role));
}

/**
 * Single decision point: `(principal, action, resource) → allow | deny`.
 * Pure and total — every path without an explicit grant returns deny.
 */
export function decide(
  principal: AuthzPrincipal,
  action: AuthzAction,
  resource: AuthzResource = {},
): AuthzDecision {
  const definition = authzActionDefinition(action);
  if (!definition) return deny('unknown-action');

  if (!isKnownScope(principal.actorScope)) return deny('missing-scope');
  if (actorScopeOf(principal.tenantId) !== principal.actorScope)
    return deny('missing-scope');

  // Cross-scope principals can never satisfy an action of the other scope.
  if (definition.scope !== principal.actorScope) return deny('scope-mismatch');

  const activeRoles = principal.roles.filter(
    (role) => roleScopeOf(role) === principal.actorScope,
  );
  if (activeRoles.length === 0) return deny('role-not-granted');

  if (
    activeRoles.includes('WAREHOUSE_STAFF') &&
    WAREHOUSE_STAFF_DENIED_ACTIONS.includes(action)
  )
    return deny('warehouse-staff-forbidden');

  const grantedRoles = activeRoles.filter(
    (role) => definition.grants[role] !== undefined,
  );
  if (grantedRoles.length === 0) return deny('role-not-granted');

  if (definition.scope === 'TENANT') {
    if (resource.tenantId != null && resource.tenantId !== principal.tenantId)
      return deny('resource-out-of-scope');
    if (
      resource.ownerUserId != null &&
      resource.ownerUserId !== principal.userId
    )
      return deny('resource-out-of-scope');
    return ALLOW;
  }

  if (resource.warehouseId != null && !hasAllWarehouseGrant(grantedRoles)) {
    const assigned = principal.warehouseIds;
    if (!assigned || !assigned.includes(resource.warehouseId))
      return deny('resource-out-of-scope');
  }
  return ALLOW;
}

/** Any-of semantics for routes that expose more than one action. */
export function decideAnyAction(
  principal: AuthzPrincipal,
  actions: readonly AuthzAction[],
  resource: AuthzResource = {},
): AuthzDecision {
  let last: AuthzDecision = deny('unknown-action');
  for (const action of actions) {
    last = decide(principal, action, resource);
    if (last.allowed) return last;
  }
  return last;
}

/**
 * Route role gate. The authority for role requirements is this module, not the
 * guard: a required role set must be known, single-scope, and match the
 * principal's actor scope before any intersection is considered.
 */
export function decideRoles(
  principal: AuthzPrincipal,
  requiredRoles: readonly AuthRole[],
): AuthzDecision {
  if (requiredRoles.length === 0) return ALLOW;
  const scopes = new Set<ActorScope>();
  for (const role of requiredRoles) {
    const scope = roleScopeOf(role);
    if (!scope) return deny('unknown-role');
    scopes.add(scope);
  }
  if (scopes.size !== 1) return deny('scope-mismatch');
  const [requiredScope] = [...scopes];
  if (requiredScope === undefined) return deny('scope-mismatch');
  if (!isKnownScope(principal.actorScope)) return deny('missing-scope');
  if (principal.actorScope !== requiredScope) return deny('scope-mismatch');
  if (actorScopeOf(principal.tenantId) !== principal.actorScope)
    return deny('missing-scope');
  const held = principal.roles.filter(
    (role) => roleScopeOf(role) === principal.actorScope,
  );
  if (!requiredRoles.some((role) => held.includes(role)))
    return deny('role-not-granted');
  return ALLOW;
}

/** Legacy `@RequirePermissions` gate: every listed permission must be held. */
export function decidePermissions(
  principal: AuthzPrincipal,
  requiredPermissions: readonly string[],
): AuthzDecision {
  if (requiredPermissions.length === 0) return ALLOW;
  if (!isKnownScope(principal.actorScope)) return deny('missing-scope');
  return requiredPermissions.every((permission) =>
    principal.permissions.includes(permission),
  )
    ? ALLOW
    : deny('role-not-granted');
}
