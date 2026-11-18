import 'reflect-metadata';
import {
  assertWritableStrategy,
  parseReason,
  parseRuleDefinition,
  toRoutingRuleSnapshot,
  parseVersion,
  referencedWarehouses,
} from './rule-configuration';

const valid = () => ({
  name: 'North policy',
  kind: 'ALLOCATION',
  warehouseId: null,
  exceptionTenantId: null,
  priority: 0,
  condition: { kind: 'ALL', conditions: [] },
  action: { strategy: 'NEAREST_WAREHOUSE' },
});

describe('parseRuleDefinition', () => {
  it('returns a trimmed immutable definition when the allocation configuration is valid', () => {
    const input = { ...valid(), name: '  North policy  ' };
    const result = parseRuleDefinition(input);
    expect(result).toMatchObject({ name: 'North policy', priority: 0 });
    expect(Object.isFrozen(result.condition)).toBe(true);
    expect(Object.isFrozen(result)).toBe(true);
  });
  it.each([
    { name: 'x' },
    { name: ' '.repeat(10) },
    { name: 'x'.repeat(151) },
    { warehouseId: 'unknown' },
    { exceptionTenantId: 'unknown' },
    { priority: 2147483648 },
    { priority: -1 },
    { priority: 0.5 },
    { kind: 'UNKNOWN' },
    { tenantId: 'client-tenant' },
    { ownershipScope: 'TENANT' },
    { isEnabled: true },
  ])(
    'rejects an invalid definition without accepting extra input %j',
    (override) => {
      expect(() => parseRuleDefinition({ ...valid(), ...override })).toThrow();
    },
  );
  it.each(['NEAREST_WAREHOUSE', 'EXPIRY_FIRST'])(
    'accepts allocation strategy %s',
    (strategy) => {
      expect(
        parseRuleDefinition({ ...valid(), action: { strategy } }).action,
      ).toEqual({ strategy });
    },
  );
  it('rejects non-UUID carrier dependencies before saving a draft', () => {
    expect(() =>
      parseRuleDefinition({
        ...valid(),
        kind: 'CARRIER',
        action: { carrierServiceId: 'missing', fallbackServiceIds: [] },
      }),
    ).toThrow(expect.objectContaining({ code: 'RULES.INVALID_DEPENDENCY' }));
  });
  it('rejects a warehouse predicate with a non-UUID dependency', () => {
    expect(() =>
      parseRuleDefinition({
        ...valid(),
        condition: {
          kind: 'PREDICATE',
          field: 'warehouseId',
          operator: 'EQ',
          value: 'unknown',
        },
      }),
    ).toThrow(expect.objectContaining({ code: 'RULES.INVALID_DEPENDENCY' }));
  });
  it('collects distinct warehouse dependencies through nested conditions', () => {
    const id = '00000000-0000-4000-8000-000000000011';
    const rule = parseRuleDefinition({
      ...valid(),
      condition: {
        kind: 'ALL',
        conditions: [
          {
            kind: 'PREDICATE',
            field: 'warehouseId',
            operator: 'EQ',
            value: id,
          },
          {
            kind: 'ANY',
            conditions: [
              {
                kind: 'PREDICATE',
                field: 'warehouseId',
                operator: 'IN',
                values: [id],
              },
              { kind: 'PREDICATE', field: 'warehouseId', operator: 'EXISTS' },
            ],
          },
        ],
      },
    });
    expect(referencedWarehouses(rule.condition)).toEqual([id]);
  });
  it('accepts a carrier primary and distinct ordered fallback service', () => {
    const carrierServiceId = '00000000-0000-4000-8000-000000000011';
    const fallbackServiceIds = ['00000000-0000-4000-8000-000000000012'];
    expect(
      parseRuleDefinition({
        ...valid(),
        kind: 'CARRIER',
        action: { carrierServiceId, fallbackServiceIds },
      }).action,
    ).toEqual({ carrierServiceId, fallbackServiceIds });
  });
});

describe('toRoutingRuleSnapshot', () => {
  it('projects a published rule definition into the strict evaluator contract', () => {
    const definition = parseRuleDefinition({
      ...valid(),
      name: 'Nearest policy',
      warehouseId: '00000000-0000-4000-8000-000000000001',
      action: { strategy: 'NEAREST_WAREHOUSE' },
    });

    expect(
      toRoutingRuleSnapshot(
        definition,
        '00000000-0000-4000-8000-000000000002',
        2,
      ),
    ).toEqual({
      id: '00000000-0000-4000-8000-000000000002',
      version: 2,
      kind: 'ALLOCATION',
      priority: 0,
      isEnabled: true,
      exceptionTenantId: null,
      condition: { kind: 'ALL', conditions: [] },
      action: { strategy: 'NEAREST_WAREHOUSE' },
    });
  });
});

describe('rule mutation metadata', () => {
  it.each([1, 2147483646])('accepts version boundary %i', (version) => {
    expect(parseVersion(version)).toBe(version);
  });
  it.each([0, -1, 1.2, 2147483647, '1', null])(
    'rejects invalid version %j',
    (value) => {
      expect(() => parseVersion(value)).toThrow();
    },
  );
  it('requires a meaningful reason and preserves the maximum-length reason', () => {
    expect(parseReason('  publish policy  ')).toBe('publish policy');
    expect(parseReason('x'.repeat(500))).toHaveLength(500);
    for (const reason of ['', '  ', 'ok', 'x'.repeat(501), null])
      expect(() => parseReason(reason)).toThrow();
  });
});

describe('retired TOTAL_COST allocation strategy', () => {
  const allocation = (strategy: string) => ({
    name: 'North allocation',
    kind: 'ALLOCATION' as const,
    warehouseId: null,
    exceptionTenantId: null,
    priority: 4,
    condition: { kind: 'ALL' as const, conditions: [] },
    action: { strategy },
  });

  it('reads a stored TOTAL_COST rule as the nearest-warehouse strategy', () => {
    expect(parseRuleDefinition(allocation('TOTAL_COST')).action).toEqual({
      strategy: 'NEAREST_WAREHOUSE',
    });
  });

  it('rejects TOTAL_COST on create or edit with RULE.STRATEGY_RETIRED', () => {
    expect(() => assertWritableStrategy(allocation('TOTAL_COST'))).toThrow(
      expect.objectContaining({ code: 'RULE.STRATEGY_RETIRED' }),
    );
    expect(() =>
      assertWritableStrategy(allocation('NEAREST_WAREHOUSE')),
    ).not.toThrow();
  });
});
