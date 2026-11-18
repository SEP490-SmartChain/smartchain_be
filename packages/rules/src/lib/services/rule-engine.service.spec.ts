import { Test } from '@nestjs/testing';

import { RulesModule } from '../rules.module';
import type {
  RoutingRuleSnapshot,
  RuleCondition,
} from '../domain/rule-engine.types';
import { RuleEngine } from './rule-engine.service';

function rule(
  overrides: Partial<RoutingRuleSnapshot> = {},
): RoutingRuleSnapshot {
  return {
    id: 'rule-default',
    version: 1,
    kind: 'ALLOCATION',
    priority: 10,
    isEnabled: true,
    exceptionTenantId: null,
    condition: { kind: 'ALL', conditions: [] },
    action: { strategy: 'NEAREST_WAREHOUSE' },
    ...overrides,
  };
}

describe('RuleEngine.evaluate', () => {
  it.each(['ALLOCATION', 'CARRIER'] as const)(
    'returns null for %s when no effective rules are supplied',
    (type) => {
      const facts = Object.freeze({ warehouseId: 'DN', quantity: 2 });

      const result = new RuleEngine().evaluate(type, facts);

      expect(result).toBeNull();
      expect(facts).toEqual({ warehouseId: 'DN', quantity: 2 });
    },
  );

  it.each(['NEAREST_WAREHOUSE', 'EXPIRY_FIRST'] as const)(
    'returns %s and the effective rule version when its condition matches',
    (strategy) => {
      const input = rule({ action: { strategy }, version: 7 });

      const result = new RuleEngine().evaluate('ALLOCATION', {
        tenantId: 'seller-a',
        rules: [input],
      });

      expect(result).toEqual({
        ruleId: input.id,
        ruleVersion: 7,
        action: { strategy },
      });
    },
  );

  it('returns the matching seller exception before a higher-priority global rule', () => {
    const global = rule({ id: 'global', priority: 0 });
    const exception = rule({
      id: 'seller',
      priority: 99,
      exceptionTenantId: 'seller-a',
      action: { strategy: 'EXPIRY_FIRST' },
    });
    const otherSeller = rule({
      id: 'foreign',
      priority: 0,
      exceptionTenantId: 'seller-b',
      action: { strategy: 'NEAREST_WAREHOUSE' },
    });

    const result = new RuleEngine().evaluate('ALLOCATION', {
      tenantId: 'seller-a',
      rules: [global, otherSeller, exception],
    });

    expect(result?.ruleId).toBe('seller');
    expect(result?.action).toEqual({ strategy: 'EXPIRY_FIRST' });
  });

  it('returns the smallest priority and stable ID independently of snapshot order', () => {
    const inputs = [
      rule({ id: 'z', priority: 0 }),
      rule({ id: 'c', priority: 10 }),
      rule({ id: 'a', priority: 0 }),
    ];
    const engine = new RuleEngine();

    const forward = engine.evaluate('ALLOCATION', {
      tenantId: 'seller-a',
      rules: inputs,
    });
    const reverse = engine.evaluate('ALLOCATION', {
      tenantId: 'seller-a',
      rules: [...inputs].reverse(),
    });

    expect(forward?.ruleId).toBe('a');
    expect(reverse).toEqual(forward);
  });

  it('returns the global policy when an exception belongs to another seller or does not match', () => {
    const inputs = [
      rule({ id: 'foreign', exceptionTenantId: 'seller-b' }),
      rule({
        id: 'unmatched',
        exceptionTenantId: 'seller-a',
        condition: {
          kind: 'PREDICATE',
          field: 'provinceCode',
          operator: 'EQ',
          value: '01',
        },
      }),
      rule({ id: 'global' }),
    ];

    const result = new RuleEngine().evaluate('ALLOCATION', {
      tenantId: 'seller-a',
      provinceCode: '48',
      rules: inputs,
    });

    expect(result?.ruleId).toBe('global');
  });

  it('returns null when all snapshots are disabled, for another kind, or unmatched', () => {
    const inputs = [
      rule({ id: 'disabled', isEnabled: false }),
      rule({
        id: 'carrier',
        kind: 'CARRIER',
        action: {
          carrierServiceId: 'carrier-standard',
          fallbackServiceIds: [],
        },
      }),
      rule({
        id: 'unmatched',
        condition: {
          kind: 'PREDICATE',
          field: 'isCod',
          operator: 'EQ',
          value: true,
        },
      }),
    ];

    const result = new RuleEngine().evaluate('ALLOCATION', {
      tenantId: 'seller-a',
      isCod: false,
      rules: inputs,
    });

    expect(result).toBeNull();
  });

  it('returns the selected carrier and ordered fallback chain without mutating configuration', () => {
    const action = Object.freeze({
      carrierServiceId: 'express',
      fallbackServiceIds: Object.freeze(['standard', 'economy']),
    });
    const input = Object.freeze(rule({ kind: 'CARRIER', action }));
    const facts = Object.freeze({
      tenantId: 'seller-a',
      rules: Object.freeze([input]),
    });

    const result = new RuleEngine().evaluate('CARRIER', facts);

    expect(result?.action).toEqual(action);
    expect(result?.action).not.toBe(action);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result?.action)).toBe(true);
    expect(Object.isFrozen(result?.action.fallbackServiceIds)).toBe(true);
    expect(facts.rules).toEqual([input]);
  });

  it('returns the rule when nested ALL/ANY conditions match codes, flags and numeric boundaries', () => {
    const condition: RuleCondition = {
      kind: 'ALL',
      conditions: [
        {
          kind: 'PREDICATE',
          field: 'provinceCode',
          operator: 'IN',
          values: ['01', '48'],
        },
        {
          kind: 'ANY',
          conditions: [
            { kind: 'PREDICATE', field: 'isCod', operator: 'EQ', value: true },
            {
              kind: 'PREDICATE',
              field: 'weightG',
              operator: 'LTE',
              value: 2000,
            },
          ],
        },
        { kind: 'PREDICATE', field: 'itemCount', operator: 'GTE', value: 1 },
      ],
    };
    const engine = new RuleEngine();

    const matched = engine.evaluate('ALLOCATION', {
      tenantId: 'seller-a',
      provinceCode: '01',
      weightG: 2000,
      itemCount: 1,
      isCod: false,
      rules: [rule({ condition })],
    });
    const overweight = engine.evaluate('ALLOCATION', {
      tenantId: 'seller-a',
      provinceCode: '01',
      weightG: 2001,
      itemCount: 1,
      isCod: false,
      rules: [rule({ condition })],
    });

    expect(matched?.ruleId).toBe('rule-default');
    expect(overweight).toBeNull();
  });

  it.each([
    ['GT', 2000, false],
    ['GT', 2001, true],
    ['GTE', 2000, true],
    ['LT', 1999, true],
    ['LT', 2000, false],
    ['LTE', 2000, true],
    ['EQ', 2000, true],
    ['NE', 2000, false],
    ['NE', 1999, true],
  ] as const)(
    'returns the expected match for weight %s %s',
    (operator, weightG, matched) => {
      const condition: RuleCondition = {
        kind: 'PREDICATE',
        field: 'weightG',
        operator,
        value: 2000,
      };

      const result = new RuleEngine().evaluate('ALLOCATION', {
        tenantId: 'seller-a',
        weightG,
        rules: [rule({ condition })],
      });

      expect(result?.ruleId ?? null).toBe(matched ? 'rule-default' : null);
    },
  );

  it('compares VND amounts beyond Number precision without rounding', () => {
    const condition: RuleCondition = {
      kind: 'PREDICATE',
      field: 'codAmountVnd',
      operator: 'GT',
      value: '9007199254740992',
    };
    const engine = new RuleEngine();

    const equal = engine.evaluate('ALLOCATION', {
      tenantId: 'seller-a',
      codAmountVnd: '9007199254740992',
      rules: [rule({ condition })],
    });
    const higher = engine.evaluate('ALLOCATION', {
      tenantId: 'seller-a',
      codAmountVnd: '9007199254740993',
      rules: [rule({ condition })],
    });

    expect(equal).toBeNull();
    expect(higher?.ruleId).toBe('rule-default');
  });

  it.each([
    { kind: 'PREDICATE', field: 'wardCode', operator: 'EXISTS' },
    { kind: 'PREDICATE', field: 'wardCode', operator: 'NE', value: '00001' },
    {
      kind: 'PREDICATE',
      field: 'wardCode',
      operator: 'NOT_IN',
      values: ['00001'],
    },
  ])(
    'returns null when a required fact is absent for $operator',
    (condition) => {
      const result = new RuleEngine().evaluate('ALLOCATION', {
        tenantId: 'seller-a',
        rules: [{ ...rule(), condition }],
      });

      expect(result).toBeNull();
    },
  );

  it.each(['EXISTS', 'NOT_IN'] as const)(
    'matches %s using a present valid fact',
    (operator) => {
      const condition: RuleCondition =
        operator === 'EXISTS'
          ? { kind: 'PREDICATE', field: 'warehouseId', operator }
          : {
              kind: 'PREDICATE',
              field: 'warehouseId',
              operator,
              values: ['warehouse-b'],
            };

      const result = new RuleEngine().evaluate('ALLOCATION', {
        tenantId: 'seller-a',
        warehouseId: 'warehouse-a',
        rules: [rule({ condition })],
      });

      expect(result?.ruleId).toBe('rule-default');
    },
  );

  it.each([
    { version: 0 },
    { priority: -1 },
    { priority: 0.5 },
    { kind: 'RISK' },
    { isEnabled: 'true' },
    { exceptionTenantId: '' },
    { action: { strategy: 'CHEAPEST' } },
    { action: { carrierServiceId: 'x', fallbackServiceIds: [] } },
    {
      condition: { kind: 'PREDICATE', field: '__proto__', operator: 'EXISTS' },
    },
    {
      condition: {
        kind: 'PREDICATE',
        field: 'weightG',
        operator: 'EVAL',
        value: 'secret',
      },
    },
    {
      condition: {
        kind: 'PREDICATE',
        field: 'provinceCode',
        operator: 'GT',
        value: '48',
      },
    },
    {
      condition: {
        kind: 'PREDICATE',
        field: 'itemCount',
        operator: 'EQ',
        value: '1',
      },
    },
    {
      condition: {
        kind: 'PREDICATE',
        field: 'weightG',
        operator: 'IN',
        values: [],
      },
    },
    {
      condition: {
        kind: 'PREDICATE',
        field: 'weightG',
        operator: 'IN',
        values: [1, '2'],
      },
    },
    {
      condition: {
        kind: 'PREDICATE',
        field: 'weightG',
        operator: 'EXISTS',
        value: 1,
      },
    },
    { condition: { kind: 'ANY', conditions: [] } },
    { action: { strategy: 'NEAREST_WAREHOUSE', script: 'secret' } },
  ])(
    'rejects with RULES.INVALID_SNAPSHOT for malformed configuration %j',
    (overrides) => {
      const engine = new RuleEngine();

      expect(() =>
        engine.evaluate('ALLOCATION', {
          tenantId: 'seller-a',
          rules: [{ ...rule(), ...overrides }],
        }),
      ).toThrow(
        expect.objectContaining({
          code: 'RULES.INVALID_SNAPSHOT',
          category: 'VALIDATION',
          retryable: false,
        }),
      );
    },
  );

  it.each([
    { fallbackServiceIds: ['primary'] },
    { fallbackServiceIds: ['duplicate', 'duplicate'] },
    {
      fallbackServiceIds: Array.from({ length: 11 }, (_, i) => `fallback-${i}`),
    },
  ])(
    'rejects with RULES.INVALID_SNAPSHOT for invalid carrier fallback chains %j',
    ({ fallbackServiceIds }) => {
      const input = rule({
        kind: 'CARRIER',
        action: { carrierServiceId: 'primary', fallbackServiceIds },
      });

      expect(() =>
        new RuleEngine().evaluate('CARRIER', {
          tenantId: 'seller-a',
          rules: [input],
        }),
      ).toThrow(expect.objectContaining({ code: 'RULES.INVALID_SNAPSHOT' }));
    },
  );

  it.each([
    { rules: null },
    { rules: {} },
    { rules: [rule(), rule()] },
    { rules: Array.from({ length: 501 }, (_, i) => rule({ id: `rule-${i}` })) },
  ])(
    'rejects with RULES.INVALID_SNAPSHOT for invalid snapshot lists',
    ({ rules }) => {
      expect(() =>
        new RuleEngine().evaluate('ALLOCATION', {
          tenantId: 'seller-a',
          rules,
        }),
      ).toThrow(expect.objectContaining({ code: 'RULES.INVALID_SNAPSHOT' }));
    },
  );

  it.each([
    { tenantId: '' },
    { weightG: -1 },
    { weightG: NaN },
    { weightG: Infinity },
    { itemCount: 1.5 },
    { codAmountVnd: 1000 },
    { codAmountVnd: '1.5' },
    { codAmountVnd: '01' },
    { isCod: 'true' },
  ])(
    'rejects with RULES.INVALID_FACTS for invalid typed facts %j',
    (values) => {
      expect(() =>
        new RuleEngine().evaluate('ALLOCATION', {
          tenantId: 'seller-a',
          rules: [rule()],
          ...values,
        }),
      ).toThrow(expect.objectContaining({ code: 'RULES.INVALID_FACTS' }));
    },
  );

  it('rejects with RULES.INVALID_FACTS when a configured evaluation lacks verified seller identity', () => {
    expect(() =>
      new RuleEngine().evaluate('ALLOCATION', { rules: [rule()] }),
    ).toThrow(expect.objectContaining({ code: 'RULES.INVALID_FACTS' }));
  });

  it('rejects with RULES.INVALID_SNAPSHOT for cyclic or excessively deep conditions', () => {
    let condition: RuleCondition = { kind: 'ALL', conditions: [] };
    for (let i = 0; i < 8; i++)
      condition = { kind: 'ALL', conditions: [condition] };
    const cycle: { kind: string; conditions: unknown[] } = {
      kind: 'ALL',
      conditions: [],
    };
    cycle.conditions.push(cycle);

    for (const candidate of [condition, cycle]) {
      expect(() =>
        new RuleEngine().evaluate('ALLOCATION', {
          tenantId: 'seller-a',
          rules: [{ ...rule(), condition: candidate }],
        }),
      ).toThrow(expect.objectContaining({ code: 'RULES.INVALID_SNAPSHOT' }));
    }
  });

  it('rejects with RULES.INVALID_SNAPSHOT when a tree exceeds its node budget', () => {
    const leaf: RuleCondition = {
      kind: 'PREDICATE',
      field: 'isCod',
      operator: 'EXISTS',
    };
    const condition: RuleCondition = {
      kind: 'ALL',
      conditions: Array.from({ length: 3 }, () => ({
        kind: 'ALL',
        conditions: Array.from({ length: 40 }, () => leaf),
      })),
    };

    expect(() =>
      new RuleEngine().evaluate('ALLOCATION', {
        tenantId: 'seller-a',
        rules: [rule({ condition })],
      }),
    ).toThrow(expect.objectContaining({ code: 'RULES.INVALID_SNAPSHOT' }));
  });

  it('rejects accessors without executing untrusted configuration', () => {
    const getter = jest.fn(() => 'rule-default');
    const input = { ...rule() };
    Object.defineProperty(input, 'id', { get: getter });

    expect(() =>
      new RuleEngine().evaluate('ALLOCATION', {
        tenantId: 'seller-a',
        rules: [input],
      }),
    ).toThrow(expect.objectContaining({ code: 'RULES.INVALID_SNAPSHOT' }));
    expect(getter).not.toHaveBeenCalled();
  });

  it.each([
    { rules: new Array<unknown>(1) },
    {
      rules: [
        rule({
          condition: { kind: 'ALL', conditions: new Array<RuleCondition>(1) },
        }),
      ],
    },
    {
      rules: [
        rule({
          condition: {
            kind: 'PREDICATE',
            field: 'weightG',
            operator: 'NOT_IN',
            values: new Array<number>(1),
          },
        }),
      ],
    },
    {
      rules: [
        rule({
          kind: 'CARRIER',
          action: {
            carrierServiceId: 'primary',
            fallbackServiceIds: new Array<string>(1),
          },
        }),
      ],
    },
  ])(
    'rejects sparse arrays rather than treating missing entries as matches',
    ({ rules }) => {
      expect(() =>
        new RuleEngine().evaluate('ALLOCATION', {
          tenantId: 'seller-a',
          weightG: 10,
          rules,
        }),
      ).toThrow(expect.objectContaining({ code: 'RULES.INVALID_SNAPSHOT' }));
    },
  );

  it('rejects array accessors without evaluating their contents', () => {
    const getter = jest.fn(() => rule());
    const inputs: unknown[] = [null];
    Object.defineProperty(inputs, '0', { get: getter });

    expect(() =>
      new RuleEngine().evaluate('ALLOCATION', {
        tenantId: 'seller-a',
        rules: inputs,
      }),
    ).toThrow(expect.objectContaining({ code: 'RULES.INVALID_SNAPSHOT' }));
    expect(getter).not.toHaveBeenCalled();
  });

  it('exports the same injectable engine through RulesModule', async () => {
    const module = await Test.createTestingModule({
      imports: [RulesModule],
    }).compile();

    expect(module.get(RuleEngine).evaluate('ALLOCATION', {})).toBeNull();
    await module.close();
  });
});
