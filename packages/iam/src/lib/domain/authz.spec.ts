import { AUTH_ROLES, type AuthRole } from './auth.types';
import {
  AUTHZ_ACTIONS,
  PLATFORM_ROLES,
  ROLE_ACTOR_SCOPES,
  TENANT_ROLES,
  TENANT_STAFF_MANAGER_ROLES,
  TENANT_WORKSPACE_ADMIN_ROLES,
  WAREHOUSE_STAFF_DENIED_ACTIONS,
  decide,
  decideAnyAction,
  decidePermissions,
  decideRoles,
  roleScopeOf,
  type AuthzAction,
  type AuthzActionDefinition,
  type AuthzPrincipal,
} from './authz';

/** The seven role columns of the approved §2 table, in order. */
const TABLE_ROLES: readonly AuthRole[] = [
  'ORCA_ADMIN',
  'OPS_DISPATCHER',
  'WAREHOUSE_MANAGER',
  'WAREHOUSE_STAFF',
  'ORCA_ACCOUNTANT',
  'SELLER_OWNER',
  'SELLER_STAFF',
];

/** Deliberate test cast: the entries are the catalog definitions themselves. */
const ACTION_ENTRIES = Object.entries(AUTHZ_ACTIONS) as ReadonlyArray<
  [AuthzAction, AuthzActionDefinition]
>;

function principalFor(
  role: AuthRole,
  overrides: Partial<AuthzPrincipal> = {},
): AuthzPrincipal {
  const actorScope = roleScopeOf(role) ?? 'TENANT';
  return {
    userId: '00000000-0000-4000-8000-000000000001',
    tenantId:
      actorScope === 'PLATFORM' ? null : '00000000-0000-4000-8000-000000000002',
    actorScope,
    roles: [role],
    permissions: [],
    ...overrides,
  };
}

describe('authz catalog', () => {
  it('denies financial contract read to Seller Staff and custom approval to Accountant under UC-08', () => {
    expect(decide(principalFor('SELLER_STAFF'), 'contract.read').allowed).toBe(
      false,
    );
    expect(
      decide(principalFor('ORCA_ACCOUNTANT'), 'contract.approve').allowed,
    ).toBe(false);
    expect(decide(principalFor('SELLER_OWNER'), 'contract.read').allowed).toBe(
      true,
    );
    expect(decide(principalFor('ORCA_ADMIN'), 'contract.approve').allowed).toBe(
      true,
    );
  });
  it('partitions AUTH_ROLES into disjoint PLATFORM and TENANT role sets', () => {
    expect([...PLATFORM_ROLES, ...TENANT_ROLES].sort()).toEqual(
      [...AUTH_ROLES].sort(),
    );
    expect(
      PLATFORM_ROLES.filter((role) => TENANT_ROLES.includes(role)),
    ).toEqual([]);
    expect(ROLE_ACTOR_SCOPES.ORCA_ADMIN).toBe('PLATFORM');
    expect(ROLE_ACTOR_SCOPES.SELLER_OWNER).toBe('TENANT');
  });

  it('covers all 26 approved §2 actions with only the seven ORCA roles', () => {
    expect(ACTION_ENTRIES).toHaveLength(26);
    for (const [, definition] of ACTION_ENTRIES)
      for (const role of Object.keys(definition.grants))
        expect(TABLE_ROLES).toContain(role);
  });
});

describe('authz decide — approved §2 table', () => {
  it.each(ACTION_ENTRIES)(
    'allows exactly the granted roles and denies the rest for %s',
    (action, definition) => {
      for (const role of TABLE_ROLES) {
        const decision = decide(principalFor(role), action);
        const granted =
          definition.grants[role] !== undefined &&
          roleScopeOf(role) === definition.scope;
        if (granted) expect(decision).toEqual({ allowed: true });
        else expect(decision.allowed).toBe(false);
      }
    },
  );

  it.each(ACTION_ENTRIES)(
    'denies a granted role when its actor scope does not match %s',
    (action, definition) => {
      const grantedRole = TABLE_ROLES.find(
        (role) => definition.grants[role] !== undefined,
      );
      if (grantedRole === undefined) return;
      const oppositeScope =
        definition.scope === 'PLATFORM' ? 'TENANT' : 'PLATFORM';
      const principal = principalFor(grantedRole, {
        actorScope: oppositeScope,
        tenantId:
          oppositeScope === 'PLATFORM'
            ? null
            : '00000000-0000-4000-8000-000000000002',
      });

      expect(decide(principal, action).allowed).toBe(false);
    },
  );

  it('denies an unknown action', () => {
    const decision = decide(
      principalFor('ORCA_ADMIN'),
      'role.assign.unknown' as AuthzAction,
    );

    expect(decision).toEqual({ allowed: false, reason: 'unknown-action' });
  });

  it('denies a principal whose role code is not in the catalog', () => {
    const principal = principalFor('ORCA_ADMIN', {
      roles: ['ORCA_ROOT' as AuthRole],
    });

    expect(decide(principal, 'role.assign')).toEqual({
      allowed: false,
      reason: 'unknown-role',
    });
    expect(
      decide(
        principalFor('ORCA_ADMIN', {
          roles: ['ORCA_ADMIN', 'ORCA_ROOT' as AuthRole],
        }),
        'role.assign',
      ),
    ).toEqual({ allowed: false, reason: 'unknown-role' });
  });

  it('denies a principal with a missing or inconsistent actor scope', () => {
    expect(
      decide(
        { ...principalFor('SELLER_OWNER'), tenantId: null },
        'apikey.manage',
      ),
    ).toEqual({ allowed: false, reason: 'missing-scope' });
    expect(
      decide({ ...principalFor('ORCA_ADMIN'), tenantId: 't1' }, 'role.assign'),
    ).toEqual({ allowed: false, reason: 'missing-scope' });
  });
});

describe('authz decide — scope and resource boundaries', () => {
  it('denies a TENANT principal every PLATFORM action', () => {
    for (const [action, definition] of ACTION_ENTRIES) {
      if (definition.scope !== 'PLATFORM') continue;
      for (const role of TENANT_ROLES)
        expect(decide(principalFor(role), action).allowed).toBe(false);
    }
  });

  it('denies a PLATFORM principal every TENANT action', () => {
    for (const [action, definition] of ACTION_ENTRIES) {
      if (definition.scope !== 'TENANT') continue;
      for (const role of PLATFORM_ROLES)
        expect(decide(principalFor(role), action).allowed).toBe(false);
    }
  });

  it('denies an action on another tenant or another owner resource', () => {
    const owner = principalFor('SELLER_OWNER');

    expect(
      decide(owner, 'apikey.manage', { tenantId: 'other-tenant' }),
    ).toEqual({ allowed: false, reason: 'resource-out-of-scope' });
    expect(
      decide(owner, 'apikey.manage', { tenantId: owner.tenantId }),
    ).toEqual({ allowed: true });
    expect(
      decide(owner, 'cod.view.own', {
        ownerUserId: '00000000-0000-4000-8000-000000000099',
      }),
    ).toEqual({ allowed: false, reason: 'resource-out-of-scope' });
    expect(
      decide(owner, 'cod.view.own', { ownerUserId: owner.userId }),
    ).toEqual({ allowed: true });
  });

  it('requires an assignment for warehouse-scoped roles but not for all-warehouse roles', () => {
    const scoped = principalFor('WAREHOUSE_MANAGER', { warehouseIds: ['w1'] });
    const allWarehouse = principalFor('ORCA_ADMIN');

    expect(decide(scoped, 'staff.read', { warehouseId: 'w1' })).toEqual({
      allowed: true,
    });
    expect(decide(scoped, 'staff.read', { warehouseId: 'w2' })).toEqual({
      allowed: false,
      reason: 'resource-out-of-scope',
    });
    expect(
      decide({ ...scoped, warehouseIds: undefined }, 'staff.read', {
        warehouseId: 'w1',
      }),
    ).toEqual({ allowed: false, reason: 'resource-out-of-scope' });
    expect(decide(allWarehouse, 'staff.read', { warehouseId: 'w2' })).toEqual({
      allowed: true,
    });
  });

  it('denies WAREHOUSE_STAFF every financial, COD, invoice and API-key action', () => {
    const staff = principalFor('WAREHOUSE_STAFF');

    for (const action of WAREHOUSE_STAFF_DENIED_ACTIONS)
      expect(decide(staff, action).allowed).toBe(false);
  });
});

describe('authz decide — all-warehouse is not all-permissions', () => {
  it('denies ORCA_ADMIN the accountant-only financial actions', () => {
    for (const action of [
      'invoice.issue',
      'payout.approve',
      'cod.reconcile',
    ] as AuthzAction[])
      expect(decide(principalFor('ORCA_ADMIN'), action)).toEqual({
        allowed: false,
        reason: 'role-not-granted',
      });
  });

  it('denies ORCA_ACCOUNTANT the admin-only platform actions', () => {
    for (const action of [
      'role.assign',
      'warehouse.assign',
      'staff.invite',
      'staff.lock',
      'seller.suspend',
      'seller.reactivate',
    ] as AuthzAction[])
      expect(decide(principalFor('ORCA_ACCOUNTANT'), action)).toEqual({
        allowed: false,
        reason: 'role-not-granted',
      });
  });

  it('unions multiple roles only inside one actor scope', () => {
    const platform = principalFor('OPS_DISPATCHER', {
      roles: ['OPS_DISPATCHER', 'ORCA_ACCOUNTANT'],
    });

    expect(decide(platform, 'audit.read').allowed).toBe(true);
    expect(decide(platform, 'invoice.issue').allowed).toBe(true);
    expect(decide(platform, 'role.assign').allowed).toBe(false);

    const mixed = principalFor('ORCA_ADMIN', {
      roles: ['ORCA_ADMIN', 'SELLER_OWNER'],
    });
    expect(decide(mixed, 'role.assign')).toEqual({
      allowed: false,
      reason: 'scope-mismatch',
    });
    expect(decide(mixed, 'apikey.manage').allowed).toBe(false);
  });

  it('preserves same-scope multi-role union when one role is WAREHOUSE_STAFF', () => {
    const principal = principalFor('WAREHOUSE_STAFF', {
      roles: ['WAREHOUSE_STAFF', 'ORCA_ACCOUNTANT'],
    });

    expect(decide(principal, 'invoice.issue')).toEqual({ allowed: true });
    expect(decide(principal, 'cod.reconcile')).toEqual({ allowed: true });
  });
});

describe('authz decideAnyAction / decideRoles / decidePermissions', () => {
  it('allows the seller status route for either suspend or reactivate', () => {
    const admin = principalFor('ORCA_ADMIN');

    expect(
      decideAnyAction(admin, ['seller.suspend', 'seller.reactivate']).allowed,
    ).toBe(true);
    expect(
      decideAnyAction(principalFor('ORCA_ACCOUNTANT'), [
        'seller.suspend',
        'seller.reactivate',
      ]).allowed,
    ).toBe(false);
    expect(decideAnyAction(admin, []).allowed).toBe(false);
  });

  it('requires a known, single-scope role set that matches the principal', () => {
    expect(
      decideRoles(principalFor('TENANT_ADMIN'), ['TENANT_ADMIN', 'DISPATCHER'])
        .allowed,
    ).toBe(true);
    expect(decideRoles(principalFor('DISPATCHER'), ['TENANT_ADMIN'])).toEqual({
      allowed: false,
      reason: 'role-not-granted',
    });
    expect(decideRoles(principalFor('ORCA_ADMIN'), ['TENANT_ADMIN'])).toEqual({
      allowed: false,
      reason: 'scope-mismatch',
    });
    expect(
      decideRoles(principalFor('ORCA_ADMIN'), ['TENANT_ADMIN', 'ORCA_ADMIN']),
    ).toEqual({ allowed: false, reason: 'scope-mismatch' });
    expect(
      decideRoles(principalFor('ORCA_ADMIN'), ['ORCA_ROOT' as AuthRole]),
    ).toEqual({ allowed: false, reason: 'unknown-role' });
    expect(
      decideRoles(
        principalFor('ORCA_ADMIN', { roles: ['ORCA_ADMIN', 'SELLER_OWNER'] }),
        ['ORCA_ADMIN'],
      ),
    ).toEqual({ allowed: false, reason: 'scope-mismatch' });
    expect(decideRoles(principalFor('ORCA_ADMIN'), []).allowed).toBe(true);
  });

  it('requires every declared permission to be held', () => {
    const principal = principalFor('DISPATCHER', {
      permissions: ['orders.read'],
    });

    expect(decidePermissions(principal, ['orders.read']).allowed).toBe(true);
    expect(
      decidePermissions(principal, ['orders.read', 'orders.write']),
    ).toEqual({ allowed: false, reason: 'role-not-granted' });
    expect(decidePermissions(principal, []).allowed).toBe(true);
    expect(
      decidePermissions({ ...principal, roles: ['DISPATCHER', 'ORCA_ADMIN'] }, [
        'orders.read',
      ]),
    ).toEqual({ allowed: false, reason: 'scope-mismatch' });
  });
});

describe('authz tenant capability role sets (AUTH-P2-05)', () => {
  it('grants the workspace-logo capability to SELLER_OWNER only', () => {
    expect(
      decideRoles(principalFor('SELLER_OWNER'), TENANT_WORKSPACE_ADMIN_ROLES)
        .allowed,
    ).toBe(true);
    expect(
      decideRoles(principalFor('TENANT_ADMIN'), TENANT_WORKSPACE_ADMIN_ROLES),
    ).toEqual({ allowed: false, reason: 'role-not-granted' });
    expect(
      decideRoles(principalFor('DISPATCHER'), TENANT_WORKSPACE_ADMIN_ROLES),
    ).toEqual({ allowed: false, reason: 'role-not-granted' });
    expect(
      decideRoles(principalFor('SELLER_STAFF'), TENANT_WORKSPACE_ADMIN_ROLES),
    ).toEqual({ allowed: false, reason: 'role-not-granted' });
    expect(
      decideRoles(principalFor('ORCA_ADMIN'), TENANT_WORKSPACE_ADMIN_ROLES),
    ).toEqual({ allowed: false, reason: 'scope-mismatch' });
  });

  it('grants staff management to SELLER_OWNER only', () => {
    expect(
      decideRoles(principalFor('SELLER_OWNER'), TENANT_STAFF_MANAGER_ROLES)
        .allowed,
    ).toBe(true);
    for (const role of [
      'TENANT_ADMIN',
      'DISPATCHER',
      'ACCOUNTANT',
      'SELLER_STAFF',
    ] as const) {
      expect(
        decideRoles(principalFor(role), TENANT_STAFF_MANAGER_ROLES),
      ).toEqual({ allowed: false, reason: 'role-not-granted' });
    }
    expect(
      decideRoles(principalFor('ORCA_ADMIN'), TENANT_STAFF_MANAGER_ROLES),
    ).toEqual({ allowed: false, reason: 'scope-mismatch' });
  });
});

describe('authz catalog — §2 #26 apikey.read', () => {
  it('uses the approved v3 TENANT/read correction for SELLER_OWNER', () => {
    expect(AUTHZ_ACTIONS['apikey.read']).toEqual({
      scope: 'TENANT',
      grants: { SELLER_OWNER: 'read' },
    });
    expect(decide(principalFor('SELLER_OWNER'), 'apikey.read')).toEqual({
      allowed: true,
    });
    for (const role of TABLE_ROLES.filter((code) => code !== 'SELLER_OWNER'))
      expect(decide(principalFor(role), 'apikey.read').allowed).toBe(false);
  });
});
