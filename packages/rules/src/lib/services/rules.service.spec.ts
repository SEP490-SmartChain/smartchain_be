import 'reflect-metadata';
import type { AuthzPrincipal } from '@smartchain/iam';
import type { RuleConfigurationRepository } from '../ports/rule-configuration.repository';
import type { RuleSnapshotCache } from '../ports/rule-snapshot-cache';
import {
  parseRuleDefinition,
  type RuleRecord,
} from '../domain/rule-configuration';
import { RuleEngine } from './rule-engine.service';
import { RulesService } from './rules.service';

const id = '00000000-0000-4000-8000-000000000010';
const sellerId = '00000000-0000-4000-8000-000000000020';
const warehouseId = '00000000-0000-4000-8000-000000000030';
const admin: AuthzPrincipal = {
  userId: '00000000-0000-4000-8000-000000000001',
  actorScope: 'PLATFORM',
  tenantId: null,
  roles: ['ORCA_ADMIN'],
  permissions: [],
};
const input = () =>
  parseRuleDefinition({
    name: 'Routing policy',
    kind: 'ALLOCATION',
    warehouseId: null,
    exceptionTenantId: null,
    priority: 0,
    condition: { kind: 'ALL', conditions: [] },
    action: { strategy: 'NEAREST_WAREHOUSE' },
  });
const row = (): RuleRecord => ({
  ...input(),
  id,
  version: 3,
  publishedVersion: 2,
  isEnabled: true,
  createdAt: '2026-10-11T00:00:00.000Z',
  updatedAt: '2026-10-11T00:00:00.000Z',
});

describe('RulesService', () => {
  let repository: jest.Mocked<RuleConfigurationRepository>;
  let cache: jest.Mocked<RuleSnapshotCache>;
  let targets: { verify: jest.Mock; list: jest.Mock };
  let service: RulesService;
  it('loads metadata options only after checking the configuration actor', async () => {
    const query = { kind: 'CARRIER_SERVICE' as const, limit: 20 };
    await service.targetsList(admin, query);
    expect(targets.list).toHaveBeenCalledWith({
      platformUserId: admin.userId,
      ...query,
    });
    expect(() =>
      service.targetsList({ ...admin, roles: ['WAREHOUSE_STAFF'] }, query),
    ).toThrow(expect.objectContaining({ code: 'AUTH.FORBIDDEN' }));
  });
  beforeEach(() => {
    repository = {
      list: jest.fn(),
      get: jest.fn(),
      history: jest.fn(),
      create: jest.fn(),
      change: jest.fn(),
      reorder: jest.fn(),
      effective: jest.fn(),
      published: jest.fn(),
      definitionAt: jest.fn(),
    };
    cache = { get: jest.fn(), put: jest.fn() };
    targets = { verify: jest.fn().mockResolvedValue(true), list: jest.fn() };
    service = new RulesService(repository, cache, new RuleEngine(), targets);
    repository.get.mockResolvedValue(row());
    repository.change.mockResolvedValue(row());
    repository.definitionAt.mockResolvedValue(input());
  });

  it('creates a disabled draft using platform ownership instead of a client tenant', async () => {
    repository.create.mockResolvedValue({
      ...row(),
      version: 1,
      publishedVersion: null,
      isEnabled: false,
    });
    const result = await service.create(admin, input(), 'New policy');
    expect(result).toMatchObject({ version: 1, isEnabled: false });
    expect(repository.create).toHaveBeenCalledWith(
      {
        actorScope: 'PLATFORM',
        platformUserId: admin.userId,
        action: 'rule.read',
      },
      input(),
      'New policy',
      undefined,
    );
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'WAREHOUSE_STAFF',
    'WAREHOUSE_MANAGER',
    'ORCA_ACCOUNTANT',
    'SUPER_ADMIN',
  ] as const)('rejects %s without writing a rule', async (role) => {
    const tenant = role.startsWith('SELLER');
    const actor: AuthzPrincipal = {
      ...admin,
      roles: [role],
      actorScope: tenant ? 'TENANT' : 'PLATFORM',
      tenantId: tenant ? sellerId : null,
    };
    await expect(
      service.create(actor, input(), 'New policy'),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
    expect(repository.create).not.toHaveBeenCalled();
  });
  it('rejects a mixed platform and seller identity before reading configuration', () => {
    expect(() =>
      service.get({ ...admin, roles: ['ORCA_ADMIN', 'SELLER_OWNER'] }, id),
    ).toThrow(expect.objectContaining({ code: 'AUTH.FORBIDDEN' }));
    expect(repository.get).not.toHaveBeenCalled();
  });
  it('rejects an Ops draft targeting an unassigned warehouse', async () => {
    await expect(
      service.create(
        { ...admin, roles: ['OPS_DISPATCHER'], warehouseIds: [] },
        { ...input(), warehouseId },
        'New policy',
      ),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
    expect(repository.create).not.toHaveBeenCalled();
  });
  it('allows Ops to configure a currently assigned warehouse', async () => {
    await service.create(
      { ...admin, roles: ['OPS_DISPATCHER'], warehouseIds: [warehouseId] },
      { ...input(), warehouseId },
      'New policy',
      undefined,
    );
    expect(repository.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ warehouseId }),
      'New policy',
      undefined,
    );
  });
  it('keeps draft edits separate from publication', async () => {
    await service.edit(admin, id, 3, input(), 'Draft change');
    expect(repository.change).toHaveBeenCalledWith(
      expect.anything(),
      id,
      3,
      { operation: 'EDIT', definition: input() },
      'Draft change',
    );
    expect(targets.verify).not.toHaveBeenCalled();
  });
  it('validates dependencies before publishing a new version', async () => {
    await service.publish(admin, id, 3, 'Publish policy');
    expect(targets.verify).toHaveBeenCalledWith({
      platformUserId: admin.userId,
      warehouseId: null,
      carrierServiceIds: [],
      referencedWarehouseIds: [],
    });
    expect(repository.change).toHaveBeenCalledWith(
      expect.anything(),
      id,
      3,
      { operation: 'PUBLISH' },
      'Publish policy',
    );
  });
  it('rejects a stale publication before checking targets or writing', async () => {
    await expect(
      service.publish(admin, id, 2, 'Publish policy'),
    ).rejects.toMatchObject({ code: 'RULES.STALE_VERSION' });
    expect(targets.verify).not.toHaveBeenCalled();
    expect(repository.change).not.toHaveBeenCalled();
  });
  it('rejects publication when a dependency is unavailable', async () => {
    targets.verify.mockResolvedValue(false);
    await expect(
      service.publish(admin, id, 3, 'Publish policy'),
    ).rejects.toMatchObject({ code: 'RULES.INVALID_DEPENDENCY' });
    expect(repository.change).not.toHaveBeenCalled();
  });
  it('fails closed when the composition root has no catalog verifier', async () => {
    const unwired = new RulesService(repository, cache, new RuleEngine());
    await expect(
      unwired.publish(admin, id, 3, 'Publish policy'),
    ).rejects.toMatchObject({ code: 'RULES.DEPENDENCY_UNAVAILABLE' });
    expect(repository.change).not.toHaveBeenCalled();
  });
  it('checks the historical dependencies before rolling back into a new version', async () => {
    await service.rollback(admin, id, 3, 1, 'Restore first policy');
    expect(repository.definitionAt).toHaveBeenCalledWith(
      expect.anything(),
      id,
      1,
    );
    expect(repository.change).toHaveBeenCalledWith(
      expect.anything(),
      id,
      3,
      { operation: 'ROLLBACK', targetVersion: 1 },
      'Restore first policy',
    );
  });
  it('does not roll back when old dependencies no longer exist', async () => {
    targets.verify.mockResolvedValue(false);
    await expect(
      service.rollback(admin, id, 3, 1, 'Restore policy'),
    ).rejects.toMatchObject({ code: 'RULES.INVALID_DEPENDENCY' });
    expect(repository.change).not.toHaveBeenCalled();
  });
  it('records the explicit disable and deletion operations with optimistic versions', async () => {
    await service.disable(admin, id, 3, 'Disable policy');
    await service.remove(admin, id, 3, 'Delete policy');
    expect(repository.change.mock.calls.map((call) => call[3])).toEqual([
      { operation: 'DISABLE' },
      { operation: 'DELETE' },
    ]);
  });
  it.each([
    { entries: [] },
    { entries: [{ id, expectedVersion: 3, priority: -1 }] },
    {
      entries: [
        { id, expectedVersion: 3, priority: 0 },
        { id, expectedVersion: 3, priority: 1 },
      ],
    },
  ])('rejects an invalid reorder $entries before mutating', ({ entries }) => {
    expect(() => service.reorder(admin, entries, 'Reorder policy')).toThrow();
    expect(repository.reorder).not.toHaveBeenCalled();
  });
  it('sends a complete reorder to one atomic repository operation', async () => {
    const entries = [{ id, expectedVersion: 3, priority: 0 }];
    await service.reorder(admin, entries, 'Reorder policy');
    expect(repository.reorder).toHaveBeenCalledWith(
      expect.anything(),
      entries,
      'Reorder policy',
    );
  });
  it('uses immutable cached AST only after reading current authorized publication pointers', async () => {
    const snapshot = {
      id,
      version: 2,
      kind: 'ALLOCATION' as const,
      isEnabled: true,
      exceptionTenantId: null,
      priority: 0,
      condition: input().condition,
      action: input().action,
    };
    repository.effective.mockResolvedValue([{ id, version: 2 }]);
    cache.get.mockResolvedValue(snapshot);
    expect(
      await service.evaluate(admin, 'ALLOCATION', {
        tenantId: sellerId,
        rules: [],
      }),
    ).toMatchObject({ ruleId: id, ruleVersion: 2 });
    expect(repository.effective).toHaveBeenCalledWith(
      expect.objectContaining({ platformUserId: admin.userId }),
      'ALLOCATION',
    );
    expect(repository.published).not.toHaveBeenCalled();
  });
  it('ignores client-provided rule snapshots and repopulates a cache miss from PostgreSQL', async () => {
    repository.effective.mockResolvedValue([{ id, version: 2 }]);
    cache.get.mockResolvedValue(null);
    const snapshot = {
      id,
      version: 2,
      kind: 'ALLOCATION' as const,
      isEnabled: true,
      exceptionTenantId: null,
      priority: 0,
      condition: input().condition,
      action: input().action,
    };
    repository.published.mockResolvedValue(snapshot);
    const result = await service.evaluate(admin, 'ALLOCATION', {
      tenantId: sellerId,
      rules: [{ id: 'client-rule' }],
    });
    expect(result?.ruleId).toBe(id);
    expect(cache.put).toHaveBeenCalledWith(snapshot);
  });
  it('stops using a disabled rule even while an immutable cache entry still exists', async () => {
    repository.effective.mockResolvedValue([]);
    expect(
      await service.evaluate(admin, 'ALLOCATION', { tenantId: sellerId }),
    ).toBeNull();
    expect(cache.get).not.toHaveBeenCalled();
  });
});
