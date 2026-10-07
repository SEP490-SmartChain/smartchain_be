export const RULE_TYPES = ['ALLOCATION', 'CARRIER'] as const;
export type RuleType = (typeof RULE_TYPES)[number];

export type RuleFacts = Readonly<Record<string, unknown>>;

export interface RuleEvaluation {
  readonly action: Readonly<Record<string, unknown>>;
  readonly ruleId: string;
}
