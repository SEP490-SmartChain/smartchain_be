import { prioritizeOriginalAccount } from './return-candidate-order';

const quote = (accountId: string) => ({ accountId, carrierCode: accountId });

describe('prioritizeOriginalAccount', () => {
  it('puts the original carrier account first while keeping the ranked order of the rest', () => {
    const result = prioritizeOriginalAccount(
      [quote('ghn-a'), quote('ghtk-a'), quote('vtp-a')],
      'ghtk-a',
    );

    expect(result.map((c) => c.accountId)).toEqual([
      'ghtk-a',
      'ghn-a',
      'vtp-a',
    ]);
  });

  it('keeps the ranked order when the original account cannot quote', () => {
    const result = prioritizeOriginalAccount(
      [quote('ghn-a'), quote('vtp-a')],
      'ghtk-a',
    );

    expect(result.map((c) => c.accountId)).toEqual(['ghn-a', 'vtp-a']);
  });

  it('keeps the ranked order when there is no original account', () => {
    const result = prioritizeOriginalAccount(
      [quote('ghn-a'), quote('ghtk-a')],
      null,
    );

    expect(result.map((c) => c.accountId)).toEqual(['ghn-a', 'ghtk-a']);
  });

  it('does not mutate the input list', () => {
    const input = [quote('ghn-a'), quote('ghtk-a')];

    prioritizeOriginalAccount(input, 'ghtk-a');

    expect(input.map((c) => c.accountId)).toEqual(['ghn-a', 'ghtk-a']);
  });
});
