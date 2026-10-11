import { Injectable } from '@nestjs/common';

import { invalidRuleFacts } from '../domain/rule-engine.errors';
import { RULE_FIELDS } from '../domain/rule-engine.types';
import type {
  RoutingRuleSnapshot,
  RuleCondition,
  RuleEvaluation,
  RuleFacts,
  RuleType,
} from '../domain/rule-engine.types';
import {
  isDataObject,
  isFieldValue,
  isIdentifier,
  isRuleField,
  parseRuleSnapshots,
} from '../domain/rule-snapshot';

function matches(condition: RuleCondition, facts: RuleFacts): boolean {
  if (condition.kind === 'ALL')
    return condition.conditions.every((item) => matches(item, facts));
  if (condition.kind === 'ANY')
    return condition.conditions.some((item) => matches(item, facts));
  if (!('field' in condition) || !Object.hasOwn(facts, condition.field))
    return false;
  const actual = facts[condition.field];
  if (!isFieldValue(condition.field, actual)) return false;
  if (condition.operator === 'EXISTS') return true;
  if ('values' in condition) {
    const contained = condition.values.includes(actual);
    return condition.operator === 'IN' ? contained : !contained;
  }
  if (!('value' in condition)) return false;
  if (condition.operator === 'EQ') return actual === condition.value;
  if (condition.operator === 'NE') return actual !== condition.value;
  const left =
    RULE_FIELDS[condition.field] === 'VND' ? BigInt(String(actual)) : actual;
  const right =
    RULE_FIELDS[condition.field] === 'VND'
      ? BigInt(String(condition.value))
      : condition.value;
  if (
    (typeof left !== 'number' && typeof left !== 'bigint') ||
    (typeof right !== 'number' && typeof right !== 'bigint')
  )
    return false;
  switch (condition.operator) {
    case 'GT':
      return left > right;
    case 'GTE':
      return left >= right;
    case 'LT':
      return left < right;
    case 'LTE':
      return left <= right;
  }
}

function precedes(
  candidate: RoutingRuleSnapshot,
  current: RoutingRuleSnapshot,
): boolean {
  if (
    (candidate.exceptionTenantId === null) !==
    (current.exceptionTenantId === null)
  )
    return candidate.exceptionTenantId !== null;
  return (
    candidate.priority < current.priority ||
    (candidate.priority === current.priority && candidate.id < current.id)
  );
}

@Injectable()
export class RuleEngine {
  /** Pure evaluation of server-loaded effective snapshots in facts.rules (SS-1085, BR-25). */
  evaluate(type: RuleType, facts: RuleFacts): RuleEvaluation | null {
    if ((type !== 'ALLOCATION' && type !== 'CARRIER') || !isDataObject(facts))
      throw invalidRuleFacts();
    const rules = parseRuleSnapshots(
      Object.hasOwn(facts, 'rules') ? facts.rules : [],
    );
    if (
      rules.length > 0 &&
      (!Object.hasOwn(facts, 'tenantId') || !isIdentifier(facts.tenantId))
    )
      throw invalidRuleFacts();
    for (const field of Object.keys(facts)) {
      if (isRuleField(field) && !isFieldValue(field, facts[field]))
        throw invalidRuleFacts();
    }
    let matched: RoutingRuleSnapshot | undefined;
    for (const rule of rules) {
      if (
        !rule.isEnabled ||
        rule.kind !== type ||
        (rule.exceptionTenantId !== null &&
          rule.exceptionTenantId !== facts.tenantId) ||
        !matches(rule.condition, facts)
      )
        continue;
      if (!matched || precedes(rule, matched)) matched = rule;
    }
    return matched
      ? Object.freeze({
          action: matched.action,
          ruleId: matched.id,
          ruleVersion: matched.version,
        })
      : null;
  }
}
