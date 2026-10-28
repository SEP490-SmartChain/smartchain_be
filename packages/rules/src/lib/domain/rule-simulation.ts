import { invalidRuleFacts } from './rule-engine.errors';
import type { RuleDefinition } from './rule-configuration';
import type {
  RuleField,
  RuleType,
  RoutingRuleAction,
} from './rule-engine.types';
import { isDataObject, isFieldValue, isRuleField } from './rule-snapshot';
import type {
  AllocationSimulationProjection,
  CarrierSimulationProjection,
} from '@orca/shared';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export interface SimulationInput {
  readonly kind: RuleType;
  readonly sample: Readonly<Record<string, string | number | boolean>> & {
    readonly sellerId: string;
  };
  readonly candidate?: { readonly ruleId: string; readonly version: number };
  readonly projection?: Record<string, unknown>;
}
export interface SimulationRule {
  readonly id: string;
  readonly version: number;
  readonly definition: RuleDefinition;
}
export const SIMULATION_OUTCOMES = [
  'OTHER_SELLER',
  'OTHER_WAREHOUSE',
  'MISSING_FACTS',
  'NOT_MATCHED',
  'MATCHED',
  'SELECTED',
] as const;
export interface SimulationTrace {
  readonly ruleId: string;
  readonly ruleVersion: number;
  readonly name: string;
  readonly priority: number;
  readonly scope: 'SELLER_EXCEPTION' | 'GLOBAL';
  readonly outcome: (typeof SIMULATION_OUTCOMES)[number];
  readonly missingFields: readonly RuleField[];
}
export interface SimulationResult {
  readonly kind: RuleType;
  readonly mode: 'PUBLISHED' | 'SAVED_VERSION';
  readonly match:
    | (Omit<SimulationTrace, 'outcome' | 'missingFields'> & {
        readonly action: RoutingRuleAction;
      })
    | null;
  readonly trace: readonly SimulationTrace[];
  readonly carrierServices: readonly {
    readonly id: string;
    readonly name: string;
    readonly role: 'PRIMARY' | 'FALLBACK';
  }[];
  readonly pending: readonly ('ALLOCATION_PREVIEW' | 'CARRIER_QUOTE')[];
  readonly allocation?: AllocationSimulationProjection;
  readonly carrierQuote?: CarrierSimulationProjection;
}

export function parseSimulationInput(value: unknown): SimulationInput {
  if (
    !isDataObject(value) ||
    Object.keys(value).some(
      (key) => !['kind', 'sample', 'candidate', 'projection'].includes(key),
    ) ||
    (value.kind !== 'ALLOCATION' && value.kind !== 'CARRIER') ||
    !isDataObject(value.sample)
  )
    throw invalidRuleFacts();
  const sample: Record<string, string | number | boolean> = {};
  for (const [field, item] of Object.entries(value.sample)) {
    if (field === 'sellerId' || field === 'warehouseId') {
      if (typeof item !== 'string' || !UUID.test(item))
        throw invalidRuleFacts();
    } else if (
      !isRuleField(field) ||
      field === 'tenantId' ||
      !isFieldValue(field, item)
    )
      throw invalidRuleFacts();
    if (
      typeof item !== 'string' &&
      typeof item !== 'number' &&
      typeof item !== 'boolean'
    )
      throw invalidRuleFacts();
    sample[field] =
      typeof item === 'string' &&
      (field === 'sellerId' || field === 'warehouseId')
        ? item.toLowerCase()
        : item;
  }
  const sellerId = sample['sellerId'];
  if (typeof sellerId !== 'string' || !sellerId) throw invalidRuleFacts();
  if (Object.hasOwn(value, 'projection') && !isDataObject(value['projection']))
    throw invalidRuleFacts();
  let candidate: SimulationInput['candidate'];
  if (Object.hasOwn(value, 'candidate')) {
    const input = value.candidate;
    if (
      !isDataObject(input) ||
      Object.keys(input).some((key) => !['ruleId', 'version'].includes(key)) ||
      typeof input.ruleId !== 'string' ||
      !UUID.test(input.ruleId) ||
      typeof input.version !== 'number' ||
      !Number.isInteger(input.version) ||
      input.version < 1 ||
      input.version > 2147483646
    )
      throw invalidRuleFacts();
    candidate = {
      ruleId: input.ruleId.toLowerCase(),
      version: input.version,
    };
  }
  return {
    kind: value.kind,
    sample: { ...sample, sellerId },
    ...(candidate ? { candidate } : {}),
    ...(isDataObject(value['projection'])
      ? { projection: value['projection'] }
      : {}),
  };
}

export function missingSimulationFields(
  condition: RuleDefinition['condition'],
  facts: Readonly<Record<string, unknown>>,
): readonly RuleField[] {
  if ('field' in condition)
    return Object.hasOwn(facts, condition.field) ? [] : [condition.field];
  return [
    ...new Set(
      condition.conditions.flatMap((item) =>
        missingSimulationFields(item, facts),
      ),
    ),
  ];
}
