import 'reflect-metadata';
import type { AuthzPrincipal } from '@orca/iam';
import type {
  AllocationSimulationPort,
  CarrierSimulationPort,
} from '@orca/shared';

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
  let allocation: jest.Mocked<AllocationSimulationPort>;
  let carrier: jest.Mocked<CarrierSimulationPort>;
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
    allocation = {
      preview: jest.fn().mockReturnValue({
        basis: 'SIMULATED_INPUT',
        strategy: 'NEAREST_WAREHOUSE',
        status: 'BACKORDER',
        reason: 'INSUFFICIENT_STOCK',
        candidates: [],
        lots: [],
        parcels: [],
        estimatedTotalVnd: null,
        globalOptimum: false,
      }),
    };
    carrier = {
      preview: jest.fn().mockReturnValue({
        basis: 'SIMULATED_INPUT',
        selectedServiceId: fallbackId,
        candidates: [],
      }),
    };
    service = new RulesService(
      repository,
      cache,
      new RuleEngine(),
      targets,
      allocation,
      carrier,
    );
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
  const allocationRequest = () => ({
    kind: 'ALLOCATION',
    sample: {
      sellerId,
      provinceCode: '01',
      itemCount: 2,
      codAmountVnd: '10000',
      isCod: true,
    },
    projection: {
      asOf: '2026-10-26',
      destinationProvince: '01',
      destinationRegion: 'NORTH',
      items: [
        {
          productId: 'SKU',
          qty: 2,
          unitValueVnd: '5000',
          trackExpiry: false,
          minOutboundDays: 0,
          active: true,
        },
      ],
      warehouses: [],
      stock: [],
      codVnd: '12000',
      buyerFreightVnd: '2000',
      splitPenaltyVnd: '0',
      expiryRiskVnd: '0',
    },
  });
  const carrierRequest = () => ({
    kind: 'CARRIER',
    sample: { sellerId, provinceCode: '01', weightG: 1500 },
    projection: {
      measurements: {
        weightGram: 1500,
        lengthCm: 10,
        widthCm: 10,
        heightCm: 10,
      },
      tariffs: [{ serviceId }, { serviceId: fallbackId }],
    },
  });
  const carrierPolicy = () => {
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
  };
  it('projects using the selected immutable policy strategy and clears the pending marker', async () => {
    repository.definitionAt.mockResolvedValue(
      definition({ action: { strategy: 'EXPIRY_FIRST' } }),
    );
    const request = allocationRequest();
    const before = JSON.stringify(request);
    const result = await service.simulate(actor, request);
    expect(allocation.preview).toHaveBeenCalledWith(
      request.projection,
      'EXPIRY_FIRST',
    );
    expect(result.allocation).toEqual({
      basis: 'SIMULATED_INPUT',
      strategy: 'NEAREST_WAREHOUSE',
      status: 'BACKORDER',
      reason: 'INSUFFICIENT_STOCK',
      candidates: [],
      lots: [],
      parcels: [],
      estimatedTotalVnd: null,
      globalOptimum: false,
    });
    expect(result.pending).toEqual([]);
    expect(carrier.preview).not.toHaveBeenCalled();
    expect(JSON.stringify(request)).toBe(before);
  });
  it('validates the snapshot even without a matching policy but never returns a default plan', async () => {
    repository.effective.mockResolvedValue([]);
    const request = allocationRequest();
    const result = await service.simulate(actor, request);
    expect(allocation.preview).toHaveBeenCalledWith(
      request.projection,
      'NEAREST_WAREHOUSE',
    );
    expect(result).toMatchObject({ match: null, pending: [] });
    expect(result).not.toHaveProperty('allocation');
  });
  it.each([
    { provinceCode: '79' },
    { itemCount: 3 },
    { codAmountVnd: '12000' },
    { isCod: false },
  ])(
    'rejects policy facts inconsistent with the snapshot: %j',
    async (changed) => {
      const request = allocationRequest();
      await expect(
        service.simulate(actor, {
          ...request,
          sample: { ...request.sample, ...changed },
        }),
      ).rejects.toMatchObject({ code: 'RULES.INVALID_FACTS' });
      expect(allocation.preview).not.toHaveBeenCalled();
    },
  );
  it.each([null, {}, [{}], [{ qty: '2' }]])(
    'rejects invalid item counts before invoking the owner projection: %j',
    async (items) => {
      const request = allocationRequest();
      await expect(
        service.simulate(actor, {
          ...request,
          projection: { ...request.projection, items },
        }),
      ).rejects.toMatchObject({ code: 'RULES.INVALID_FACTS' });
      expect(allocation.preview).not.toHaveBeenCalled();
    },
  );
  it('accepts a non-COD snapshot whose collection contains only buyer freight', async () => {
    const request = allocationRequest();
    await service.simulate(actor, {
      ...request,
      sample: { ...request.sample, codAmountVnd: '0', isCod: false },
      projection: { ...request.projection, codVnd: '2000' },
    });
    expect(allocation.preview).toHaveBeenCalledTimes(1);
  });
  it('passes an exact saved strategy to the owner rather than the published strategy', async () => {
    const result = await service.simulate(actor, {
      ...allocationRequest(),
      sample: { sellerId, provinceCode: '79' },
      projection: {
        ...allocationRequest().projection,
        destinationProvince: '79',
      },
      candidate: { ruleId: id, version: 3 },
    });
    expect(result.match?.ruleVersion).toBe(3);
    expect(allocation.preview).toHaveBeenCalledWith(
      expect.anything(),
      'NEAREST_WAREHOUSE',
    );
  });
  it('fails closed when the allocation projection port is not wired', async () => {
    const unwired = new RulesService(
      repository,
      cache,
      new RuleEngine(),
      targets,
    );
    await expect(
      unwired.simulate(actor, allocationRequest()),
    ).rejects.toMatchObject({ code: 'RULES.DEPENDENCY_UNAVAILABLE' });
  });
  it('passes only the verified primary/fallback chain to rating in policy order', async () => {
    carrierPolicy();
    const request = carrierRequest();
    const result = await service.simulate(
      { ...actor, roles: ['ORCA_ADMIN'] },
      request,
    );
    expect(carrier.preview).toHaveBeenCalledWith(request.projection, [
      serviceId,
      fallbackId,
    ]);
    expect(result.carrierQuote).toEqual({
      basis: 'SIMULATED_INPUT',
      selectedServiceId: fallbackId,
      candidates: [],
    });
    expect(result.pending).toEqual([]);
    expect(allocation.preview).not.toHaveBeenCalled();
  });
  it.each([null, [], {}, { weightGram: '1500' }, { weightGram: 1499 }])(
    'rejects a carrier snapshot whose measurements do not bind to the policy facts: %j',
    async (measurements) => {
      carrierPolicy();
      const request = carrierRequest();
      await expect(
        service.simulate(actor, {
          ...request,
          projection: { ...request.projection, measurements },
        }),
      ).rejects.toMatchObject({ code: 'RULES.INVALID_FACTS' });
      expect(carrier.preview).not.toHaveBeenCalled();
    },
  );
  it('validates unmatched carrier input locally without catalog discovery or a selected quote', async () => {
    repository.effective.mockResolvedValue([]);
    const request = carrierRequest();
    const result = await service.simulate(actor, request);
    expect(carrier.preview).toHaveBeenCalledWith(request.projection, [
      serviceId,
      fallbackId,
    ]);
    expect(result).toMatchObject({
      match: null,
      pending: [],
      carrierServices: [],
    });
    expect(result).not.toHaveProperty('carrierQuote');
    expect(targets.list).not.toHaveBeenCalled();
  });
  it('propagates owner validation failure instead of reporting unmatched data as valid', async () => {
    repository.effective.mockResolvedValue([]);
    const error = new Error('Synthetic owner rejects the snapshot');
    carrier.preview.mockImplementation(() => {
      throw error;
    });
    await expect(service.simulate(actor, carrierRequest())).rejects.toBe(error);
    expect(targets.list).not.toHaveBeenCalled();
  });
  it('fails closed when the carrier projection port is not wired', async () => {
    carrierPolicy();
    const unwired = new RulesService(
      repository,
      cache,
      new RuleEngine(),
      targets,
    );
    await expect(
      unwired.simulate(actor, carrierRequest()),
    ).rejects.toMatchObject({ code: 'RULES.DEPENDENCY_UNAVAILABLE' });
  });
  it('denies Admin-only allocation before any projection or policy read', async () => {
    await expect(
      service.simulate(
        { ...actor, roles: ['ORCA_ADMIN'] },
        allocationRequest(),
      ),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
    expect(repository.effective).not.toHaveBeenCalled();
    expect(targets.verify).not.toHaveBeenCalled();
    expect(allocation.preview).not.toHaveBeenCalled();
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
