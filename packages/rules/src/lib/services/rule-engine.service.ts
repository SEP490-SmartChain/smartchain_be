import { Injectable } from '@nestjs/common';

import type {
  RuleEvaluation,
  RuleFacts,
  RuleType,
} from '../domain/rule-engine.types';

@Injectable()
export class RuleEngine {
  /** SS-1049: Sprint 3 publishes the nullable contract; execution follows later. */
  evaluate(_type: RuleType, _facts: RuleFacts): RuleEvaluation | null {
    void _type;
    void _facts;
    return null;
  }
}
