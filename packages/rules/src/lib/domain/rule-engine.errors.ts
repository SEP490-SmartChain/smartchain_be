import { ApplicationError } from '@smartchain/shared';

export function invalidRuleSnapshot(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'RULES.INVALID_SNAPSHOT',
    message:
      'The rule snapshot is invalid. Review its conditions and action before evaluation.',
    messageKey: 'rules.invalidSnapshot',
  });
}

export function invalidRuleFacts(): ApplicationError {
  return new ApplicationError({
    category: 'VALIDATION',
    code: 'RULES.INVALID_FACTS',
    message:
      'Rule facts require a verified seller and valid values with explicit units.',
    messageKey: 'rules.invalidFacts',
  });
}
