import { Test } from '@nestjs/testing';

import { RulesModule } from '../rules.module';
import { RuleEngine } from './rule-engine.service';

describe('RuleEngine.evaluate', () => {
  it.each(['ALLOCATION', 'CARRIER'] as const)(
    'returns null for %s while rule execution is deferred',
    (type) => {
      const facts = Object.freeze({ warehouseId: 'DN', quantity: 2 });

      const result = new RuleEngine().evaluate(type, facts);

      expect(result).toBeNull();
      expect(facts).toEqual({ warehouseId: 'DN', quantity: 2 });
    },
  );

  it('exports the same injectable engine through RulesModule', async () => {
    const module = await Test.createTestingModule({
      imports: [RulesModule],
    }).compile();

    expect(module.get(RuleEngine).evaluate('ALLOCATION', {})).toBeNull();
    await module.close();
  });
});
