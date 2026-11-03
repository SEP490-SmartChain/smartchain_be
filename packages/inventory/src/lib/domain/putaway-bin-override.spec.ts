import 'reflect-metadata';
import { putawayBinOverrideCommand } from './putaway-bin-override';
const task = '00000000-0000-4000-8000-00000000000a',
  actor = '00000000-0000-4000-8000-00000000000b';
const input = {
  operationKey: task,
  expectedVersion: 1,
  toBinId: actor,
  reason: 'Safe handling aisle',
};
describe('SS-1304 Manager override operation', () => {
  it('normalizes UUID identity and binds the exact version/bin/reason', () => {
    const c = putawayBinOverrideCommand(task, actor, input);
    expect(c.key.length).toBeLessThanOrEqual(160);
    expect(
      putawayBinOverrideCommand(task.toUpperCase(), actor.toUpperCase(), {
        ...input,
        operationKey: task.toUpperCase(),
        toBinId: actor.toUpperCase(),
      }),
    ).toEqual(c);
    for (const change of [
      { expectedVersion: 2 },
      { toBinId: task },
      { reason: 'Other safe aisle' },
    ])
      expect(
        putawayBinOverrideCommand(task, actor, { ...input, ...change }).hash,
      ).not.toBe(c.hash);
  });
  it.each([
    { expectedVersion: 0 },
    { expectedVersion: 1.5 },
    { expectedVersion: 2147483647 },
    { reason: '' },
    { reason: ' a ' },
    { reason: 'x'.repeat(501) },
    { operationKey: 'bad' },
    { toBinId: 'bad' },
  ])('rejects unsafe command %j', (change) =>
    expect(() =>
      putawayBinOverrideCommand(task, actor, { ...input, ...change }),
    ).toThrow(),
  );
  it('accepts exact inclusive reason/version boundaries', () => {
    for (const reason of ['abc', 'x'.repeat(500)])
      expect(() =>
        putawayBinOverrideCommand(task, actor, {
          ...input,
          reason,
          expectedVersion: 2147483646,
        }),
      ).not.toThrow();
  });
});
