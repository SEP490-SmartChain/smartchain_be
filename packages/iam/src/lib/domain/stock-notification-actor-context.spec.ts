import 'reflect-metadata';
import {
  decideOrcaDatabaseAction,
  orcaDatabaseContext,
} from './orca-database-access';

const tenantId = '00000000-0000-4000-8000-000000000001';
const warehouseId = '00000000-0000-4000-8000-000000000002';

describe('Sprint5 notification settings action scope', () => {
  it('allows seller owners to manage their seller defaults only', () => {
    const owner = {
      userId: '00000000-0000-4000-8000-000000000003',
      tenantId,
      actorScope: 'TENANT' as const,
      roles: ['SELLER_OWNER' as const],
      permissions: [],
    };
    expect(
      decideOrcaDatabaseAction(owner, 'stock_notification.read').allowed,
    ).toBe(true);
    expect(
      orcaDatabaseContext(owner, 'stock_notification.update'),
    ).toMatchObject({
      actorScope: 'TENANT',
      tenantId,
    });
    expect(
      decideOrcaDatabaseAction(owner, 'stock_notification.update', {
        tenantId: '00000000-0000-4000-8000-000000000099',
      }).allowed,
    ).toBe(false);
  });

  it('requires an assigned warehouse for Ops overrides and denies staff', () => {
    const ops = {
      userId: '00000000-0000-4000-8000-000000000004',
      tenantId: null,
      actorScope: 'PLATFORM' as const,
      roles: ['OPS_DISPATCHER' as const],
      permissions: [],
      warehouseIds: [warehouseId],
    };
    expect(
      decideOrcaDatabaseAction(ops, 'stock_notification.read').allowed,
    ).toBe(false);
    expect(
      orcaDatabaseContext(ops, 'stock_notification.update', {
        warehouseId,
        tenantId,
      }),
    ).toMatchObject({ actorScope: 'PLATFORM', warehouseId });
    expect(
      decideOrcaDatabaseAction(ops, 'stock_notification.update', {
        warehouseId: '00000000-0000-4000-8000-000000000099',
      }).allowed,
    ).toBe(false);
    const staff = { ...ops, roles: ['WAREHOUSE_STAFF' as const] };
    expect(
      decideOrcaDatabaseAction(staff, 'stock_notification.update', {
        warehouseId,
      }).allowed,
    ).toBe(false);
  });
});
