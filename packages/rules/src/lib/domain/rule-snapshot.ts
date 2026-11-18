import { invalidRuleSnapshot } from './rule-engine.errors';
import { RULE_FIELDS } from './rule-engine.types';
import type {
  RoutingRuleAction,
  RoutingRuleSnapshot,
  RuleCondition,
  RuleField,
  RuleType,
  RuleValue,
} from './rule-engine.types';

export const MAX_RULES = 500;
const MAX_CONDITION_DEPTH = 8;
const MAX_CONDITION_NODES = 100;
const MAX_VALUES = 50;
const MAX_FALLBACKS = 10;

export function isDataObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    Object.values(Object.getOwnPropertyDescriptors(value)).every(
      (item) => 'value' in item,
    )
  );
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function isDataArray(value: unknown, maxLength: number): value is unknown[] {
  if (
    !Array.isArray(value) ||
    value.length > maxLength ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return false;
  // Array.every/map skip holes; a sparse ALL condition must not become unconditional.
  for (let i = 0; i < value.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
    if (!descriptor || !('value' in descriptor)) return false;
  }
  return true;
}

export function isRuleField(value: unknown): value is RuleField {
  return typeof value === 'string' && Object.hasOwn(RULE_FIELDS, value);
}

export function isIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    value.trim() === value
  );
}

export function isFieldValue(
  field: RuleField,
  value: unknown,
): value is RuleValue {
  switch (RULE_FIELDS[field]) {
    case 'TEXT':
      return isIdentifier(value);
    case 'INTEGER':
      return (
        typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      );
    case 'BOOLEAN':
      return typeof value === 'boolean';
    case 'VND':
      return typeof value === 'string' && /^(0|[1-9]\d{0,17})$/.test(value);
  }
}

function parseCondition(
  value: unknown,
  depth: number,
  budget: { remaining: number },
): RuleCondition {
  if (
    !isDataObject(value) ||
    depth > MAX_CONDITION_DEPTH ||
    --budget.remaining < 0
  ) {
    throw invalidRuleSnapshot();
  }
  if (value.kind === 'ALL' || value.kind === 'ANY') {
    if (
      !hasOnlyKeys(value, ['kind', 'conditions']) ||
      !isDataArray(value.conditions, MAX_VALUES) ||
      (value.kind === 'ANY' && value.conditions.length === 0)
    ) {
      throw invalidRuleSnapshot();
    }
    return Object.freeze({
      kind: value.kind,
      conditions: Object.freeze(
        value.conditions.map((item: unknown) =>
          parseCondition(item, depth + 1, budget),
        ),
      ),
    });
  }
  if (value.kind !== 'PREDICATE' || !isRuleField(value.field))
    throw invalidRuleSnapshot();
  const field = value.field;
  if (
    value.operator === 'EXISTS' &&
    hasOnlyKeys(value, ['kind', 'field', 'operator'])
  ) {
    return Object.freeze({
      kind: 'PREDICATE',
      field,
      operator: value.operator,
    });
  }
  if (value.operator === 'IN' || value.operator === 'NOT_IN') {
    if (
      !hasOnlyKeys(value, ['kind', 'field', 'operator', 'values']) ||
      !isDataArray(value.values, MAX_VALUES) ||
      value.values.length === 0 ||
      !value.values.every((item: unknown) => isFieldValue(field, item))
    )
      throw invalidRuleSnapshot();
    // The values above are narrowed individually; copy them through the same guard for a typed immutable result.
    const values = value.values.filter((item: unknown): item is RuleValue =>
      isFieldValue(field, item),
    );
    return Object.freeze({
      kind: 'PREDICATE',
      field,
      operator: value.operator,
      values: Object.freeze(values),
    });
  }
  const operator = value.operator;
  if (
    operator !== 'EQ' &&
    operator !== 'NE' &&
    operator !== 'GT' &&
    operator !== 'GTE' &&
    operator !== 'LT' &&
    operator !== 'LTE'
  ) {
    throw invalidRuleSnapshot();
  }
  if (
    !hasOnlyKeys(value, ['kind', 'field', 'operator', 'value']) ||
    !isFieldValue(field, value.value) ||
    (operator !== 'EQ' &&
      operator !== 'NE' &&
      RULE_FIELDS[field] !== 'INTEGER' &&
      RULE_FIELDS[field] !== 'VND')
  ) {
    throw invalidRuleSnapshot();
  }
  return Object.freeze({
    kind: 'PREDICATE',
    field,
    operator,
    value: value.value,
  });
}

/** Retired allocation strategy ("Tổng chi phí"): read as NEAREST_WAREHOUSE, never written again. */
export const RETIRED_STRATEGY = 'TOTAL_COST';

function parseAction(kind: RuleType, value: unknown): RoutingRuleAction {
  if (!isDataObject(value)) throw invalidRuleSnapshot();
  if (kind === 'ALLOCATION') {
    if (
      !hasOnlyKeys(value, ['strategy']) ||
      (value.strategy !== 'NEAREST_WAREHOUSE' &&
        value.strategy !== 'EXPIRY_FIRST' &&
        value.strategy !== RETIRED_STRATEGY)
    ) {
      throw invalidRuleSnapshot();
    }
    // Rules saved before the retirement stay valid and behave as nearest-warehouse.
    return Object.freeze({
      strategy:
        value.strategy === RETIRED_STRATEGY
          ? 'NEAREST_WAREHOUSE'
          : value.strategy,
    });
  }
  if (
    !hasOnlyKeys(value, ['carrierServiceId', 'fallbackServiceIds']) ||
    !isIdentifier(value.carrierServiceId) ||
    !isDataArray(value.fallbackServiceIds, MAX_FALLBACKS) ||
    !value.fallbackServiceIds.every(isIdentifier) ||
    new Set(value.fallbackServiceIds).size !==
      value.fallbackServiceIds.length ||
    value.fallbackServiceIds.includes(value.carrierServiceId)
  )
    throw invalidRuleSnapshot();
  const fallbackServiceIds = value.fallbackServiceIds.filter(isIdentifier);
  return Object.freeze({
    carrierServiceId: value.carrierServiceId,
    fallbackServiceIds: Object.freeze(fallbackServiceIds),
  });
}

/** Validate persisted JSON too: corrupt configuration must not silently fall back to another policy. */
export function parseRuleSnapshots(
  value: unknown,
): readonly RoutingRuleSnapshot[] {
  if (!isDataArray(value, MAX_RULES)) throw invalidRuleSnapshot();
  const ids = new Set<string>();
  return value.map((item: unknown): RoutingRuleSnapshot => {
    if (
      !isDataObject(item) ||
      !hasOnlyKeys(item, [
        'id',
        'version',
        'kind',
        'priority',
        'isEnabled',
        'exceptionTenantId',
        'condition',
        'action',
      ]) ||
      !isIdentifier(item.id) ||
      ids.has(item.id) ||
      !Number.isSafeInteger(item.version) ||
      typeof item.version !== 'number' ||
      item.version < 1 ||
      (item.kind !== 'ALLOCATION' && item.kind !== 'CARRIER') ||
      typeof item.priority !== 'number' ||
      !Number.isSafeInteger(item.priority) ||
      item.priority < 0 ||
      typeof item.isEnabled !== 'boolean' ||
      (item.exceptionTenantId !== null && !isIdentifier(item.exceptionTenantId))
    ) {
      throw invalidRuleSnapshot();
    }
    ids.add(item.id);
    return Object.freeze({
      id: item.id,
      version: item.version,
      kind: item.kind,
      priority: item.priority,
      isEnabled: item.isEnabled,
      exceptionTenantId: item.exceptionTenantId,
      condition: parseCondition(item.condition, 1, {
        remaining: MAX_CONDITION_NODES,
      }),
      action: parseAction(item.kind, item.action),
    });
  });
}
