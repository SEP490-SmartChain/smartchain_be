import 'reflect-metadata';
import type { AuthzPrincipal } from './authz';
import { ORCA_ROLES } from './auth.types';
import {
  decideOrcaDatabaseAction,
  orcaDatabaseContext,
} from './orca-database-access';

const owner: AuthzPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  tenantId: '00000000-0000-4000-8000-000000000002',
  actorScope: 'TENANT',
  roles: ['SELLER_OWNER'],
  permissions: [],
};
describe('Priced seller catalog actor context', () => {
  it.each(ORCA_ROLES)(
    'grants only Seller Owner read and update, for %s',
    (role) => {
      const seller = role.startsWith('SELLER');
      const actor: AuthzPrincipal = {
        ...owner,
        actorScope: seller ? 'TENANT' : 'PLATFORM',
        tenantId: seller ? owner.tenantId : null,
        roles: [role],
      };
      for (const action of ['catalog.read', 'catalog.update'] as const)
        expect(decideOrcaDatabaseAction(actor, action).allowed).toBe(
          role === 'SELLER_OWNER',
        );
    },
  );
  it('takes the tenant and user from the principal and denies injected scope or mixed/legacy roles', () => {
    expect(orcaDatabaseContext(owner, 'catalog.update')).toEqual({
      actorScope: 'TENANT',
      tenantId: owner.tenantId,
      sellerUserId: owner.userId,
      action: 'catalog.update',
    });
    expect(
      decideOrcaDatabaseAction(owner, 'catalog.update', {
        tenantId: '00000000-0000-4000-8000-000000000003',
      }).allowed,
    ).toBe(false);
    for (const roles of [
      ['SELLER_OWNER', 'ORCA_ADMIN'],
      ['SELLER_OWNER', 'TENANT_ADMIN'],
      ['TENANT_ADMIN'],
    ] as const)
      expect(
        decideOrcaDatabaseAction({ ...owner, roles }, 'catalog.read').allowed,
      ).toBe(false);
    expect(
      decideOrcaDatabaseAction({ ...owner, tenantId: null }, 'catalog.update')
        .allowed,
    ).toBe(false);
  });
});
