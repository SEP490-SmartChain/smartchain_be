import 'reflect-metadata';
import type { AuthzPrincipal } from '@smartchain/iam';

import {
  parseRuleDefinition,
  type RuleDefinition,
} from '../domain/rule-configuration';
import { RuleEngine } from './rule-engine.service';
import { RulesService } from './rules.service';

const id = '00000000-0000-4000-8000-000000000010';
const other = '00000000-0000-4000-8000-000000000011';
const sellerId = '00000000-0000-4000-8000-000000000020';
const warehouseId = '00000000-0000-4000-8000-000000000030';
const serviceId = '00000000-0000-4000-8000-000000000040';
const fallbackId = '00000000-0000-4000-8000-000000000041';
const actor: AuthzPrincipal = {
  userId: id,
  actorScope: 'PLATFORM',
  tenantId: null,
  roles: ['OPS_DISPATCHER'],
  permissions: [],
};
const definition = (override: Partial<RuleDefinition> = {}) =>
  parseRuleDefinition({
    name: 'Synthetic policy',
    kind: 'ALLOCATION',
    warehouseId: null,
    exceptionTenantId: null,
    priority: 5,
    condition: {
      kind: 'PREDICATE',
      field: 'provinceCode',
      operator: 'EQ',
      value: '01',
    },
    action: { strategy: 'NEAREST_WAREHOUSE' },
    ...override,
  });
const sample = () => ({
  kind: 'ALLOCATION',
  sample: {
    sellerId,
    provinceCode: '01',
    weightG: 0,
    codAmountVnd: '0',
    isCod: false,
  },
});

describe('SS-1089 read-only rule simulation', () => {
  let repository: jest.Mocked<ConstructorParameters<typeof RulesService>[0]>;
  let cache: jest.Mocked<ConstructorParameters<typeof RulesService>[1]>;
  let targets: { verify: jest.Mock; list: jest.Mock };
  let service: RulesService;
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
    repository.effective.mockResolvedValue([{ id, version: 2 }]);
    repository.definitionAt.mockResolvedValue(definition());
    repository.get.mockResolvedValue({
      ...definition({
        condition: {
          kind: 'PREDICATE',
          field: 'provinceCode',
          operator: 'EQ',
          value: '79',
        },
      }),
      id,
      version: 3,
      publishedVersion: 2,
      isEnabled: true,
      createdAt: '2026-10-14T00:00:00Z',
      updatedAt: '2026-10-14T00:00:00Z',
    });
  });
  afterEach(() => {
    expect(repository.create).not.toHaveBeenCalled();
    expect(repository.change).not.toHaveBeenCalled();
    expect(repository.reorder).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });
  it('uses exact published versions and reports pending allocation rather than a fake chosen warehouse', async () => {
    const result = await service.simulate(actor, sample());
    expect(result).toMatchObject({
      mode: 'PUBLISHED',
      match: {
        ruleId: id,
        ruleVersion: 2,
        action: { strategy: 'NEAREST_WAREHOUSE' },
      },
      trace: [{ outcome: 'SELECTED' }],
      pending: ['ALLOCATION_PREVIEW'],
      carrierServices: [],
    });
    expect(result).not.toHaveProperty('selectedWarehouseId');
    expect(repository.definitionAt).toHaveBeenCalledWith(
      { actorScope: 'PLATFORM', platformUserId: id, action: 'rule.read' },
      id,
      2,
    );
  });
  it('does not persist or mutate synthetic seller facts or authenticate as that seller', async () => {
    const request = sample();
    const before = JSON.stringify(request);
    await service.simulate(actor, request);
    expect(JSON.stringify(request)).toBe(before);
    expect(repository.effective).toHaveBeenCalledWith(
      expect.objectContaining({ actorScope: 'PLATFORM', platformUserId: id }),
      'ALLOCATION',
    );
  });
  it('previews a saved draft without publishing it or replacing the operational version', async () => {
    const result = await service.simulate(actor, {
      kind: 'ALLOCATION',
      sample: { sellerId, provinceCode: '79' },
      candidate: { ruleId: id, version: 3 },
    });
    expect(result).toMatchObject({
      mode: 'SAVED_VERSION',
      match: { ruleId: id, ruleVersion: 3 },
    });
    expect(repository.get).toHaveBeenCalledWith(expect.anything(), id);
  });
  it('matches uppercase UUID references and replaces the same saved policy without an alias duplicate', async () => {
    const ruleId = '00000000-0000-4000-8000-0000000000aa';
    const scopedSeller = '00000000-0000-4000-8000-0000000000bb';
    const scopedWarehouse = '00000000-0000-4000-8000-0000000000cc';
    const policy = definition({
      warehouseId: scopedWarehouse,
      exceptionTenantId: scopedSeller,
    });
    repository.effective.mockResolvedValue([{ id: ruleId, version: 2 }]);
    repository.definitionAt.mockResolvedValue(policy);
    repository.get.mockResolvedValue({
      ...policy,
      id: ruleId,
      version: 3,
      publishedVersion: 2,
      isEnabled: true,
      createdAt: '2026-10-14T00:00:00Z',
      updatedAt: '2026-10-14T00:00:00Z',
    });
    const request = {
      kind: 'ALLOCATION',
      sample: {
        sellerId: scopedSeller.toUpperCase(),
        warehouseId: scopedWarehouse.toUpperCase(),
        provinceCode: '01',
      },
    };
    expect((await service.simulate(actor, request)).match).toMatchObject({
      ruleId,
      ruleVersion: 2,
    });
    const saved = await service.simulate(actor, {
      ...request,
      candidate: { ruleId: ruleId.toUpperCase(), version: 3 },
    });
    expect(saved.match).toMatchObject({ ruleId, ruleVersion: 3 });
    expect(saved.trace).toHaveLength(1);
    expect(repository.get).toHaveBeenCalledWith(expect.anything(), ruleId);
    expect(targets.verify).toHaveBeenCalledWith(
      expect.objectContaining({ warehouseId: scopedWarehouse }),
    );
  });
  it('previews an exact historical version even when the draft head is newer', async () => {
    const result = await service.simulate(actor, {
      ...sample(),
      candidate: { ruleId: id, version: 1 },
    });
    expect(result.match?.ruleVersion).toBe(1);
    expect(repository.definitionAt).toHaveBeenCalledWith(
      expect.anything(),
      id,
      1,
    );
  });
  it('allows an explicitly selected disabled draft to be tested without enabling it', async () => {
    repository.effective.mockResolvedValue([]);
    repository.get.mockResolvedValue({
      ...definition(),
      id,
      version: 1,
      publishedVersion: null,
      isEnabled: false,
      createdAt: '2026-10-14T00:00:00Z',
      updatedAt: '2026-10-14T00:00:00Z',
    });
    const result = await service.simulate(actor, {
      ...sample(),
      candidate: { ruleId: id, version: 1 },
    });
    expect(result.match?.ruleId).toBe(id);
  });
  it('loads fresh effective pointers and excludes disabled rules despite old cache values', async () => {
    await service.simulate(actor, sample());
    repository.effective.mockResolvedValue([]);
    expect(await service.simulate(actor, sample())).toMatchObject({
      match: null,
      trace: [],
      pending: [],
    });
    expect(repository.effective).toHaveBeenCalledTimes(2);
    expect(cache.get).not.toHaveBeenCalled();
  });
  it('prefers a matching seller exception before lower global priorities', async () => {
    repository.effective.mockResolvedValue([
      { id, version: 2 },
      { id: other, version: 1 },
    ]);
    repository.definitionAt.mockImplementation(async (_context, ruleId) =>
      definition(
        ruleId === other
          ? { exceptionTenantId: sellerId, priority: 50 }
          : { priority: 0 },
      ),
    );
    const result = await service.simulate(actor, sample());
    expect(result.match).toMatchObject({
      ruleId: other,
      scope: 'SELLER_EXCEPTION',
    });
    expect(result.trace.find((row) => row.ruleId === id)?.outcome).toBe(
      'MATCHED',
    );
  });
  it('uses stable rule ID ties and explains foreign seller and warehouse exclusions', async () => {
    repository.effective.mockResolvedValue([
      { id: other, version: 1 },
      { id, version: 2 },
    ]);
    const tied = await service.simulate(actor, sample());
    expect(tied.match?.ruleId).toBe(id);
    repository.definitionAt.mockImplementation(async (_context, ruleId) =>
      definition(
        ruleId === other ? { warehouseId } : { exceptionTenantId: other },
      ),
    );
    const denied = await service.simulate(actor, sample());
    expect(denied.match).toBeNull();
    expect(denied.trace.map((row) => row.outcome).sort()).toEqual([
      'OTHER_SELLER',
      'OTHER_WAREHOUSE',
    ]);
  });
  it('reports missing sample facts separately from mismatched values', async () => {
    const missing = await service.simulate(actor, {
      kind: 'ALLOCATION',
      sample: { sellerId },
    });
    expect(missing.trace).toMatchObject([
      { outcome: 'MISSING_FACTS', missingFields: ['provinceCode'] },
    ]);
    const different = await service.simulate(actor, {
      kind: 'ALLOCATION',
      sample: { sellerId, provinceCode: '79' },
    });
    expect(different.trace).toMatchObject([
      { outcome: 'NOT_MATCHED', missingFields: [] },
    ]);
  });
  it('verifies selected warehouse against live metadata and denies an inaccessible warehouse', async () => {
    targets.verify.mockResolvedValue(false);
    await expect(
      service.simulate(actor, {
        ...sample(),
        sample: { sellerId, warehouseId },
      }),
    ).rejects.toMatchObject({ code: 'RULES.INVALID_DEPENDENCY' });
    expect(repository.effective).not.toHaveBeenCalled();
  });
  it('returns active primary and ordered fallback metadata without fabricated quote', async () => {
    repository.definitionAt.mockResolvedValue(
      definition({
        kind: 'CARRIER',
        action: {
          carrierServiceId: serviceId,
          fallbackServiceIds: [fallbackId],
        },
      }),
    );
    targets.list.mockResolvedValue({
      items: [
        { id: fallbackId, name: 'Fallback' },
        { id: serviceId, name: 'Primary' },
      ],
      pagination: { limit: 100, hasNext: false, nextCursor: null },
    });
    const result = await service.simulate(
      { ...actor, roles: ['ORCA_ADMIN'] },
      { ...sample(), kind: 'CARRIER' },
    );
    expect(result.carrierServices).toEqual([
      { id: serviceId, name: 'Primary', role: 'PRIMARY' },
      { id: fallbackId, name: 'Fallback', role: 'FALLBACK' },
    ]);
    expect(result.pending).toEqual(['CARRIER_QUOTE']);
    expect(result).not.toHaveProperty('quoteVnd');
  });
  it('fails closed when selected carrier metadata is no longer active', async () => {
    repository.definitionAt.mockResolvedValue(
      definition({
        kind: 'CARRIER',
        action: { carrierServiceId: serviceId, fallbackServiceIds: [] },
      }),
    );
    targets.verify.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(
      service.simulate(actor, { ...sample(), kind: 'CARRIER' }),
    ).rejects.toMatchObject({ code: 'RULES.INVALID_DEPENDENCY' });
    expect(targets.list).not.toHaveBeenCalled();
  });
  it('resolves uppercase saved carrier references in canonical policy order without changing the definition', async () => {
    const primary = '00000000-0000-4000-8000-0000000000aa';
    const fallback = '00000000-0000-4000-8000-0000000000bb';
    const policy = definition({
      kind: 'CARRIER',
      action: {
        carrierServiceId: primary.toUpperCase(),
        fallbackServiceIds: [fallback.toUpperCase()],
      },
    });
    repository.definitionAt.mockResolvedValue(policy);
    targets.list.mockResolvedValue({
      items: [
        { id: fallback, name: 'Fallback' },
        { id: primary, name: 'Primary' },
      ],
      pagination: { limit: 100, hasNext: false, nextCursor: null },
    });
    const result = await service.simulate(actor, {
      ...sample(),
      kind: 'CARRIER',
    });
    expect(result.match?.action).toEqual({
      carrierServiceId: primary,
      fallbackServiceIds: [fallback],
    });
    expect(result.carrierServices.map((item) => item.id)).toEqual([
      primary,
      fallback,
    ]);
    expect(policy.action).toEqual({
      carrierServiceId: primary.toUpperCase(),
      fallbackServiceIds: [fallback.toUpperCase()],
    });
  });
  it('rejects a saved primary/fallback chain that repeats one service through UUID casing', async () => {
    const primary = '00000000-0000-4000-8000-0000000000aa';
    repository.definitionAt.mockResolvedValue(
      definition({
        kind: 'CARRIER',
        action: {
          carrierServiceId: primary,
          fallbackServiceIds: [primary.toUpperCase()],
        },
      }),
    );
    await expect(
      service.simulate(actor, { ...sample(), kind: 'CARRIER' }),
    ).rejects.toMatchObject({ code: 'RULES.INVALID_CONFIGURATION' });
    expect(targets.list).not.toHaveBeenCalled();
  });
  it('denies nonexistent future versions and a candidate from another rule kind', async () => {
    await expect(
      service.simulate(actor, {
        ...sample(),
        candidate: { ruleId: id, version: 4 },
      }),
    ).rejects.toMatchObject({ code: 'RULES.NOT_FOUND' });
    await expect(
      service.simulate(actor, {
        ...sample(),
        kind: 'CARRIER',
        candidate: { ruleId: id, version: 3 },
      }),
    ).rejects.toMatchObject({ code: 'RULES.NOT_FOUND' });
  });
  it.each([
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
    'SELLER_OWNER',
    'SELLER_STAFF',
    'SUPER_ADMIN',
  ] as const)('denies %s before reading snapshots', async (role) => {
    const tenant = role.startsWith('SELLER');
    await expect(
      service.simulate(
        {
          ...actor,
          roles: [role],
          actorScope: tenant ? 'TENANT' : 'PLATFORM',
          tenantId: tenant ? sellerId : null,
        },
        sample(),
      ),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
    expect(repository.effective).not.toHaveBeenCalled();
  });
  it('denies Admin-only allocation simulation and mixed identity', async () => {
    for (const roles of [
      ['ORCA_ADMIN'],
      ['ORCA_ADMIN', 'SELLER_OWNER'],
    ] as const)
      await expect(
        service.simulate({ ...actor, roles }, sample()),
      ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
  });
  it.each([
    { kind: 'UNKNOWN', sample: { sellerId } },
    { kind: 'ALLOCATION', sample: {} },
    { kind: 'ALLOCATION', sample: { sellerId: 'fake' } },
    { kind: 'ALLOCATION', sample: { sellerId, tenantId: sellerId } },
    { kind: 'ALLOCATION', sample: { sellerId, rules: [] } },
    { kind: 'ALLOCATION', sample: { sellerId, weightG: -1 } },
    { kind: 'ALLOCATION', sample: { sellerId, weightG: 0.5 } },
    {
      kind: 'ALLOCATION',
      sample: { sellerId, itemCount: Number.MAX_SAFE_INTEGER + 1 },
    },
    { kind: 'ALLOCATION', sample: { sellerId, codAmountVnd: 100 } },
    { kind: 'ALLOCATION', sample: { sellerId, codAmountVnd: '01' } },
    {
      kind: 'ALLOCATION',
      sample: { sellerId, codAmountVnd: '1000000000000000000' },
    },
    { kind: 'ALLOCATION', sample: { sellerId, isCod: 'false' } },
    { kind: 'ALLOCATION', sample: { sellerId, warehouseId: 'fake' } },
    { ...sample(), actorScope: 'TENANT' },
    { ...sample(), rules: [] },
    { ...sample(), candidate: null },
    { ...sample(), candidate: { ruleId: id, version: '1' } },
    { ...sample(), candidate: { ruleId: id, version: 0 } },
    { ...sample(), candidate: { ruleId: id, version: 1, definition: {} } },
  ])(
    'rejects invalid or authority-bearing sample %# without DB reads',
    async (input) => {
      await expect(service.simulate(actor, input)).rejects.toMatchObject({
        code: 'RULES.INVALID_FACTS',
      });
      expect(repository.effective).not.toHaveBeenCalled();
    },
  );
});
