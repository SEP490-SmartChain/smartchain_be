import 'reflect-metadata';
import type { OrcaDatabaseAction } from '@orca/db';

import type { AuthPrincipal, OrcaRole } from './auth.types';
import { AUTHZ_ACTIONS, decide, type AuthzAction } from './authz';
import {
  decideOrcaDatabaseAction,
  orcaDatabaseContext,
} from './orca-database-access';

const ROLES: readonly OrcaRole[] = [
  'ORCA_ADMIN',
  'OPS_DISPATCHER',
  'WAREHOUSE_MANAGER',
  'WAREHOUSE_STAFF',
  'ORCA_ACCOUNTANT',
  'SELLER_OWNER',
  'SELLER_STAFF',
];
const sellerId = '00000000-0000-4000-8000-000000000001';
const warehouseId = '00000000-0000-4000-8000-000000000002';
const foreignId = '00000000-0000-4000-8000-000000000003';

function actor(role: OrcaRole): AuthPrincipal {
  const isSeller = role === 'SELLER_OWNER' || role === 'SELLER_STAFF';
  return {
    userId: foreignId,
    sessionId: foreignId,
    tenantId: isSeller ? sellerId : null,
    actorScope: isSeller ? 'TENANT' : 'PLATFORM',
    roles: [role],
    permissions: [],
    warehouseIds: [warehouseId],
    email: 'permission-audit@example.test',
    fullName: 'Synthetic audit actor',
    phone: null,
    avatarUrl: null,
  };
}

// Independent expected outcomes: approved core-auth matrix and UC-08/BR-41/42/44.
// Do not derive this oracle from AUTHZ_ACTIONS or the runtime grant definitions.
const CORE: Readonly<Record<AuthzAction, readonly OrcaRole[]>> = {
  'role.assign': ['ORCA_ADMIN'],
  'role.assign.seller': ['SELLER_OWNER'],
  'warehouse.assign': ['ORCA_ADMIN'],
  'staff.invite': ['ORCA_ADMIN'],
  'staff.invite.seller': ['SELLER_OWNER'],
  'staff.read': ['ORCA_ADMIN', 'WAREHOUSE_MANAGER'],
  'staff.read.seller': ['SELLER_OWNER'],
  'staff.lock': ['ORCA_ADMIN'],
  'staff.lock.seller': ['SELLER_OWNER'],
  'seller.suspend': ['ORCA_ADMIN'],
  'seller.reactivate': ['ORCA_ADMIN'],
  'contract.approve': ['ORCA_ADMIN'],
  'contract.read': ['SELLER_OWNER'],
  'audit.read': [
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'ORCA_ACCOUNTANT',
  ],
  'audit.read.seller': ['SELLER_OWNER'],
  'routing.rule.set': ['ORCA_ADMIN', 'OPS_DISPATCHER'],
  'invoice.read': ['ORCA_ADMIN', 'ORCA_ACCOUNTANT'],
  'invoice.read.own': ['SELLER_OWNER'],
  'invoice.issue': ['ORCA_ACCOUNTANT'],
  'ledger.read': ['ORCA_ADMIN', 'ORCA_ACCOUNTANT'],
  'ledger.read.own': ['SELLER_OWNER'],
  'payout.approve': ['ORCA_ACCOUNTANT'],
  'cod.view.own': ['SELLER_OWNER'],
  'cod.reconcile': ['ORCA_ACCOUNTANT'],
  'apikey.manage': ['SELLER_OWNER'],
  'apikey.read': ['SELLER_OWNER'],
};

// UC-18–25,26–29,31–41,46–47. Endpoint-specific narrowing is tested in api.
const RESOURCE: Readonly<
  Partial<Record<OrcaDatabaseAction, readonly OrcaRole[]>>
> = {
  'report_options.read': [
    'SELLER_OWNER',
    'SELLER_STAFF',
    'WAREHOUSE_MANAGER',
    'OPS_DISPATCHER',
    'ORCA_ADMIN',
    'ORCA_ACCOUNTANT',
  ],
  'report_seller.read': ['SELLER_OWNER', 'SELLER_STAFF'],
  'report_inventory.read': ['SELLER_OWNER', 'WAREHOUSE_MANAGER'],
  'report_warehouse.read': ['WAREHOUSE_MANAGER', 'OPS_DISPATCHER'],
  'report_carriers.read': ['ORCA_ADMIN', 'OPS_DISPATCHER'],
  'report_finance.read': ['ORCA_ADMIN', 'ORCA_ACCOUNTANT'],
  'report_audit.read': ['ORCA_ADMIN'],
  'report_logs.read': ['ORCA_ADMIN', 'WAREHOUSE_MANAGER'],
  'report_health.read': ['ORCA_ADMIN', 'OPS_DISPATCHER'],
  'contract.read': ['SELLER_OWNER', 'ORCA_ADMIN', 'ORCA_ACCOUNTANT'],
  'contract.create': ['SELLER_OWNER', 'ORCA_ADMIN'],
  'contract.update': ['SELLER_OWNER', 'ORCA_ADMIN'],
  'tariff.read': ['SELLER_OWNER', 'ORCA_ADMIN', 'ORCA_ACCOUNTANT'],
  'tariff.create': ['ORCA_ADMIN'],
  'tariff.update': ['ORCA_ADMIN'],
  'finance.read': ['SELLER_OWNER', 'ORCA_ADMIN', 'ORCA_ACCOUNTANT'],
  'demo_payment.create': ['SELLER_OWNER'],
  'finance.create': ['ORCA_ACCOUNTANT'],
  'finance.update': ['ORCA_ACCOUNTANT'],
  'seller_notification.read': ['SELLER_OWNER'],
  'seller_notification.create': ['SELLER_OWNER'],
  'seller_notification.update': ['SELLER_OWNER'],
  'statement_review.update': ['SELLER_OWNER'],
  'payout_review.create': ['SELLER_OWNER'],
  'catalog.read': ['SELLER_OWNER'],
  'catalog.update': ['SELLER_OWNER'],
  'inventory.read': [
    'SELLER_OWNER',
    'SELLER_STAFF',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
  ],
  'inventory.update': ['WAREHOUSE_STAFF'],
  'warehouse.read': [
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
  ],
  'warehouse.create': ['ORCA_ADMIN'],
  'warehouse.update': ['WAREHOUSE_MANAGER'],
  'warehouse_status.read': [
    'ORCA_ADMIN',
    'WAREHOUSE_MANAGER',
    'OPS_DISPATCHER',
  ],
  'warehouse_status.update': ['ORCA_ADMIN'],
  'warehouse_layout.read': ['ORCA_ADMIN', 'WAREHOUSE_MANAGER'],
  'warehouse_layout.create': ['WAREHOUSE_MANAGER'],
  'warehouse_layout.update': ['WAREHOUSE_MANAGER'],
  'warehouse_downtime.read': [
    'ORCA_ADMIN',
    'WAREHOUSE_MANAGER',
    'OPS_DISPATCHER',
  ],
  'warehouse_downtime.create': ['WAREHOUSE_MANAGER'],
  'asn.read': [
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
  ],
  'asn.create': ['SELLER_OWNER', 'SELLER_STAFF'],
  'asn.update': ['SELLER_OWNER', 'SELLER_STAFF'],
  'asn.delete': ['SELLER_OWNER', 'SELLER_STAFF'],
  'asn_arrival.create': ['WAREHOUSE_STAFF'],
  'asn_count.create': ['WAREHOUSE_STAFF'],
  'receipt_ai.read': ['WAREHOUSE_STAFF'],
  'receipt_ai.create': ['WAREHOUSE_STAFF'],
  'receipt_ai.update': ['WAREHOUSE_STAFF'],
  'asn_qc.read': ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'],
  'asn_qc.create': ['WAREHOUSE_STAFF'],
  'asn_discrepancy.read': ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'],
  'asn_discrepancy.create': ['WAREHOUSE_STAFF'],
  'asn_review.read': ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'],
  'asn_review.create': ['WAREHOUSE_MANAGER'],
  'asn_evidence.read': ['WAREHOUSE_STAFF', 'WAREHOUSE_MANAGER'],
  'asn_evidence.create': ['WAREHOUSE_STAFF'],
  'asn_evidence.update': ['WAREHOUSE_STAFF'],
};

describe('SS-1302 core permission matrix', () => {
  it('requires an independently reviewed expectation for every core action', () => {
    expect(Object.keys(AUTHZ_ACTIONS).sort()).toEqual(Object.keys(CORE).sort());
  });

  it.each(Object.entries(CORE))(
    'enforces all seven roles for %s',
    (action, allowed) => {
      for (const role of ROLES) {
        expect(
          decide(actor(role), action as AuthzAction, { warehouseId }).allowed,
        ).toBe(allowed.includes(role));
      }
    },
  );
});

describe('SS-1302 resource permission matrix', () => {
  it.each(Object.entries(RESOURCE))(
    'enforces all seven roles for %s',
    (action, allowed) => {
      for (const role of ROLES) {
        expect(
          decideOrcaDatabaseAction(actor(role), action as OrcaDatabaseAction, {
            warehouseId,
          }).allowed,
        ).toBe(allowed.includes(role));
      }
    },
  );

  it.each(['SELLER_OWNER', 'SELLER_STAFF'] as const)(
    'denies another seller to %s',
    (role) => {
      expect(
        decideOrcaDatabaseAction(actor(role), 'asn.read', {
          tenantId: foreignId,
        }).allowed,
      ).toBe(false);
    },
  );

  it.each(['OPS_DISPATCHER', 'WAREHOUSE_MANAGER', 'WAREHOUSE_STAFF'] as const)(
    'denies an unassigned or revoked warehouse to %s',
    (role) => {
      expect(
        decideOrcaDatabaseAction(actor(role), 'asn.read', {
          warehouseId: foreignId,
        }).allowed,
      ).toBe(false);
      expect(
        decideOrcaDatabaseAction(
          { ...actor(role), warehouseIds: [] },
          'asn.read',
          { warehouseId },
        ).allowed,
      ).toBe(false);
    },
  );

  it('does not borrow Admin warehouse reach for a Staff-only action', () => {
    const principal = {
      ...actor('WAREHOUSE_STAFF'),
      roles: ['WAREHOUSE_STAFF', 'ORCA_ADMIN'] as const,
    };
    expect(
      decideOrcaDatabaseAction(principal, 'asn_evidence.create', {
        warehouseId: foreignId,
      }).allowed,
    ).toBe(false);
  });

  it('denies mixed scope, legacy roles, and unapproved export actions', () => {
    expect(
      decideOrcaDatabaseAction(
        { ...actor('SELLER_OWNER'), roles: ['SELLER_OWNER', 'ORCA_ADMIN'] },
        'asn.read',
        { warehouseId },
      ).allowed,
    ).toBe(false);
    expect(
      decideOrcaDatabaseAction(
        { ...actor('SELLER_OWNER'), roles: ['TENANT_ADMIN'] },
        'asn.read',
        { warehouseId },
      ).allowed,
    ).toBe(false);
    expect(
      decide(actor('ORCA_ADMIN'), 'inventory.export' as AuthzAction).allowed,
    ).toBe(false);
    expect(
      decideOrcaDatabaseAction(actor('ORCA_ADMIN'), 'finance.delete').allowed,
    ).toBe(false);
  });

  it('blocks suspended ASN intake while retaining scoped reads', () => {
    const suspended = {
      ...actor('SELLER_OWNER'),
      sellerStatus: 'SUSPENDED' as const,
    };
    expect(() => orcaDatabaseContext(suspended, 'asn.create')).toThrow(
      expect.objectContaining({ code: 'AUTH.ACCOUNT_SUSPENDED' }),
    );
    expect(orcaDatabaseContext(suspended, 'asn.read')).toMatchObject({
      tenantId: sellerId,
      action: 'asn.read',
    });
  });
});
