import 'reflect-metadata';

import type { AuthPrincipal } from '@orca/iam';
import type { RateProposalService } from '@orca/platform';
import type { RulesService } from '@orca/rules';

import { PlatformRateProposalController } from './platform-rate-proposal.controller';

const proposalId = '00000000-0000-4000-8000-000000000301';
const enabledOldRuleId = '00000000-0000-4000-8000-000000000302';
const disabledOldRuleId = '00000000-0000-4000-8000-000000000303';
const removedOldRuleId = '00000000-0000-4000-8000-000000000304';

const actor: AuthPrincipal = {
  userId: '00000000-0000-4000-8000-000000000305',
  sessionId: '00000000-0000-4000-8000-000000000306',
  tenantId: null,
  actorScope: 'PLATFORM',
  roles: ['ORCA_ADMIN'],
  warehouseIds: [],
  permissions: [],
  email: 'admin@example.test',
  fullName: 'Test Admin',
  phone: null,
  avatarUrl: null,
};

function setup() {
  const proposals = {
    get: jest.fn().mockResolvedValue({
      id: proposalId,
      status: 'PENDING',
      objective: 'CHEAPEST',
      proposedRules: [],
    }),
    ruleDefinitions: jest
      .fn()
      .mockReturnValue([{ operationKey: 'op-1', definition: { name: 'new' } }]),
    previouslyPublishedRuleIds: jest
      .fn()
      .mockResolvedValue([
        enabledOldRuleId,
        disabledOldRuleId,
        removedOldRuleId,
      ]),
    decide: jest.fn().mockResolvedValue({ id: proposalId, status: 'APPROVED' }),
  };
  const rules = {
    create: jest.fn().mockResolvedValue({ id: 'draft-1', version: 1 }),
    publish: jest.fn().mockResolvedValue({ id: 'new-rule-1', version: 2 }),
    get: jest.fn(async (_actor: AuthPrincipal, id: string) => {
      if (id === removedOldRuleId) throw new Error('RULES.NOT_FOUND');
      return { id, version: 4, isEnabled: id === enabledOldRuleId };
    }),
    remove: jest.fn().mockResolvedValue(undefined),
    disable: jest.fn().mockResolvedValue(undefined),
  };
  const controller = new PlatformRateProposalController(
    proposals as unknown as RateProposalService,
    rules as unknown as RulesService,
  );
  return { controller, proposals, rules };
}

describe('PlatformRateProposalController.approve', () => {
  it('removes enabled and disabled rules of earlier proposals for the same tier', async () => {
    const { controller, rules, proposals } = setup();

    await controller.approve(actor, proposalId, {
      note: 'Áp dụng bảng giá mới',
    });

    expect(rules.remove).toHaveBeenCalledTimes(2);
    expect(rules.remove).toHaveBeenCalledWith(
      actor,
      enabledOldRuleId,
      4,
      expect.stringContaining(proposalId),
    );
    expect(rules.remove).toHaveBeenCalledWith(
      actor,
      disabledOldRuleId,
      4,
      expect.stringContaining(proposalId),
    );
    expect(rules.disable).not.toHaveBeenCalled();
    expect(proposals.decide).toHaveBeenCalledWith(
      expect.anything(),
      proposalId,
      'APPROVED',
      'Áp dụng bảng giá mới',
      ['new-rule-1'],
    );
  });
});
