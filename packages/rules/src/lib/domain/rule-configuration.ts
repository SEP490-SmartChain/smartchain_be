import { ApplicationError } from '@orca/shared';
import {
  RETIRED_STRATEGY,
  isDataObject,
  parseRuleSnapshots,
} from './rule-snapshot';
import type { RoutingRuleSnapshot, RuleType } from './rule-engine.types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_PRIORITY = 2147483647;

export interface RuleDefinition {
  readonly name: string;
  readonly kind: RuleType;
  readonly warehouseId: string | null;
  readonly exceptionTenantId: string | null;
  readonly priority: number;
  readonly condition: RoutingRuleSnapshot['condition'];
  readonly action: RoutingRuleSnapshot['action'];
}

export interface RuleRecord extends RuleDefinition {
  readonly id: string;
  readonly version: number;
  readonly publishedVersion: number | null;
  readonly isEnabled: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RuleVersion {
  readonly version: number;
  readonly definition: RuleDefinition;
  readonly operation:
    | 'CREATE'
    | 'EDIT'
    | 'PUBLISH'
    | 'DISABLE'
    | 'ROLLBACK'
    | 'DELETE'
    | 'REORDER';
  readonly reason: string;
  readonly createdBy: string;
  readonly createdAt: string;
}

export function ruleError(
  code:
    | 'INVALID_CONFIGURATION'
    | 'NOT_FOUND'
    | 'STALE_VERSION'
    | 'IDEMPOTENCY_CONFLICT'
    | 'INVALID_DEPENDENCY'
    | 'DEPENDENCY_UNAVAILABLE',
): ApplicationError {
  const category =
    code === 'NOT_FOUND'
      ? 'NOT_FOUND'
      : code === 'STALE_VERSION' || code === 'IDEMPOTENCY_CONFLICT'
        ? 'CONFLICT'
        : code === 'DEPENDENCY_UNAVAILABLE'
          ? 'DEPENDENCY_UNAVAILABLE'
          : 'VALIDATION';
  return new ApplicationError({
    category,
    code: `RULES.${code}`,
    message: 'The routing policy operation could not be completed.',
    messageKey: `rules.${code.toLowerCase()}`,
    retryable: false,
  });
}

/** Rejects the retired strategy on create/update; stored legacy rules are still read. */
export function assertWritableStrategy(value: unknown): void {
  if (
    isDataObject(value) &&
    isDataObject(value.action) &&
    value.action['strategy'] === RETIRED_STRATEGY
  )
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'RULE.STRATEGY_RETIRED',
      message:
        'Chiến lược "Tổng chi phí" đã bỏ. Chọn "Kho gần nhất" hoặc "Hết hạn trước".',
    });
}

export function parseRuleDefinition(value: unknown): RuleDefinition {
  if (
    !isDataObject(value) ||
    Object.keys(value).some(
      (key) =>
        ![
          'name',
          'kind',
          'warehouseId',
          'exceptionTenantId',
          'priority',
          'condition',
          'action',
        ].includes(key),
    ) ||
    typeof value.name !== 'string' ||
    value.name.trim().length < 3 ||
    value.name.trim().length > 150 ||
    (value.warehouseId !== null &&
      (typeof value.warehouseId !== 'string' ||
        !UUID.test(value.warehouseId))) ||
    (value.exceptionTenantId !== null &&
      (typeof value.exceptionTenantId !== 'string' ||
        !UUID.test(value.exceptionTenantId))) ||
    typeof value.priority !== 'number' ||
    value.priority > MAX_PRIORITY
  )
    throw ruleError('INVALID_CONFIGURATION');
  const [snapshot] = parseRuleSnapshots([
    {
      id: 'configuration-validation',
      version: 1,
      isEnabled: false,
      kind: value.kind,
      priority: value.priority,
      exceptionTenantId: value.exceptionTenantId,
      condition: value.condition,
      action: value.action,
    },
  ]);
  if (!snapshot) throw ruleError('INVALID_CONFIGURATION');
  if (!referencedWarehouses(snapshot.condition).every((id) => UUID.test(id)))
    throw ruleError('INVALID_DEPENDENCY');
  if (
    'carrierServiceId' in snapshot.action &&
    ![
      snapshot.action.carrierServiceId,
      ...snapshot.action.fallbackServiceIds,
    ].every((id) => UUID.test(id))
  )
    throw ruleError('INVALID_DEPENDENCY');
  return Object.freeze({
    name: value.name.trim(),
    kind: snapshot.kind,
    warehouseId: value.warehouseId,
    exceptionTenantId: snapshot.exceptionTenantId,
    priority: snapshot.priority,
    condition: snapshot.condition,
    action: snapshot.action,
  });
}

/** Project UI/storage metadata away before sending a published rule to the evaluator. */
export function toRoutingRuleSnapshot(
  definition: RuleDefinition,
  id: string,
  version: number,
): RoutingRuleSnapshot {
  const [snapshot] = parseRuleSnapshots([
    {
      id,
      version,
      kind: definition.kind,
      priority: definition.priority,
      isEnabled: true,
      exceptionTenantId: definition.exceptionTenantId,
      condition: definition.condition,
      action: definition.action,
    },
  ]);
  if (!snapshot) throw ruleError('INVALID_CONFIGURATION');
  return snapshot;
}

export function referencedWarehouses(
  condition: RoutingRuleSnapshot['condition'],
): readonly string[] {
  if ('conditions' in condition)
    return [...new Set(condition.conditions.flatMap(referencedWarehouses))];
  if (condition.field !== 'warehouseId' || condition.operator === 'EXISTS')
    return [];
  const values = 'values' in condition ? condition.values : [condition.value];
  return values.filter((value): value is string => typeof value === 'string');
}

export function parseReason(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim().length < 3 ||
    value.trim().length > 500
  )
    throw ruleError('INVALID_CONFIGURATION');
  return value.trim();
}

export function parseVersion(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value >= MAX_PRIORITY
  )
    throw ruleError('INVALID_CONFIGURATION');
  return value;
}
