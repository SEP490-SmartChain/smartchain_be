export const RULE_TYPES = ['ALLOCATION', 'CARRIER'] as const;
export type RuleType = (typeof RULE_TYPES)[number];

export type RuleFacts = Readonly<Record<string, unknown>>;

export const RULE_FIELDS = {
  tenantId: 'TEXT',
  provinceCode: 'TEXT',
  wardCode: 'TEXT',
  warehouseId: 'TEXT',
  weightG: 'INTEGER',
  itemCount: 'INTEGER',
  codAmountVnd: 'VND',
  isCod: 'BOOLEAN',
  deliveryTier: 'TEXT',
} as const;
export type RuleField = keyof typeof RULE_FIELDS;
export type RuleValue = string | number | boolean;

export type RuleCondition =
  | {
      readonly kind: 'ALL' | 'ANY';
      readonly conditions: readonly RuleCondition[];
    }
  | {
      readonly kind: 'PREDICATE';
      readonly field: RuleField;
      readonly operator: 'EXISTS';
    }
  | {
      readonly kind: 'PREDICATE';
      readonly field: RuleField;
      readonly operator: 'IN' | 'NOT_IN';
      readonly values: readonly RuleValue[];
    }
  | {
      readonly kind: 'PREDICATE';
      readonly field: RuleField;
      readonly operator: 'EQ' | 'NE' | 'GT' | 'GTE' | 'LT' | 'LTE';
      readonly value: RuleValue;
    };

export type RoutingRuleAction =
  | { readonly strategy: 'NEAREST_WAREHOUSE' | 'EXPIRY_FIRST' | 'TOTAL_COST' }
  | {
      readonly carrierServiceId: string;
      readonly fallbackServiceIds: readonly string[];
    };

/** Server-loaded effective versions, never rule definitions supplied by a seller. */
export interface RoutingRuleSnapshot {
  readonly id: string;
  readonly version: number;
  readonly kind: RuleType;
  readonly priority: number;
  readonly isEnabled: boolean;
  readonly exceptionTenantId: string | null;
  readonly condition: RuleCondition;
  readonly action: RoutingRuleAction;
}

export interface RuleEvaluation {
  readonly action: Readonly<Record<string, unknown>>;
  readonly ruleId: string;
  /** Additive traceability field; consumers can persist the effective version. */
  readonly ruleVersion?: number;
}
