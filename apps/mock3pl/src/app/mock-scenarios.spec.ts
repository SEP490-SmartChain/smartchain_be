import {
  chooseScenario,
  mockDirectory,
  scenarioMix,
  scenarioSteps,
  MOCK_SCENARIOS,
} from './mock-scenarios';

describe('Simulator scenario scripts', () => {
  it('selects repeatable weighted scenarios at exact boundaries', () => {
    expect(chooseScenario('HAPPY:3,LOST:1', 0)).toBe('HAPPY');
    expect(chooseScenario('HAPPY:3,LOST:1', 0.749)).toBe('HAPPY');
    expect(chooseScenario('HAPPY:3,LOST:1', 0.75)).toBe('LOST');
    expect(() => scenarioMix('HAPPY:0')).toThrow('INVALID_SCENARIO_MIX');
    expect(() => scenarioMix('HAPPY:1:extra')).toThrow('INVALID_SCENARIO_MIX');
    expect(() => scenarioMix('LOST:1,LOST:1')).toThrow('INVALID_SCENARIO_MIX');
  });
  it('uses only masked fixture contacts across three isolated carrier directories', () => {
    const directories = ['GHN', 'GHTK', 'VIETTEL_POST'].map(mockDirectory);
    expect(directories.flatMap((d) => d.hubs)).toHaveLength(6);
    const couriers = directories.flatMap((d) => d.couriers);
    expect(new Set(couriers.map((c) => c.code)).size).toBe(24);
    expect(couriers.every((c) => c.phoneMasked.includes('*'))).toBe(true);
  });
  it.each(MOCK_SCENARIOS)(
    'produces a deterministic %s script without adding standard states',
    (code) => {
      const steps = scenarioSteps(code, 'GHN', 1000);
      expect(steps).toEqual(scenarioSteps(code, 'GHN', 1000));
      expect(steps[0]?.status).toBe('PICKED_UP');
      expect(
        steps.every((s) =>
          [
            'PICKED_UP',
            'IN_TRANSIT',
            'DELIVERY_FAILED',
            'RETURNING',
            'RETURNED',
            'DELIVERED',
          ].includes(s.status),
        ),
      ).toBe(true);
    },
  );
  it('keeps three distinct failed attempts before returning to the source hub', () => {
    const steps = scenarioSteps('RETURN_3_FAILS', 'GHN', 1000);
    expect(
      steps
        .filter((s) => s.eventCode === 'DELIVERY_FAILED')
        .map((s) => s.attempt),
    ).toEqual([1, 2, 3]);
    expect(steps.at(-1)).toMatchObject({
      status: 'RETURNED',
      hub: { code: 'GHN-H1' },
    });
  });
  it('raises reweigh, short COD, lost and delayed evidence as operational events', () => {
    expect(
      scenarioSteps('REWEIGH', 'GHN', 1000).find(
        (s) => s.eventCode === 'REWEIGH',
      ),
    ).toMatchObject({ weightGram: 1500 });
    expect(
      scenarioSteps('COD_SHORT', 'GHN', 1000).some(
        (s) => s.eventCode === 'COD_SHORT',
      ),
    ).toBe(true);
    expect(scenarioSteps('LOST', 'GHN', 1000).at(-1)).toMatchObject({
      eventCode: 'LOST',
      status: 'IN_TRANSIT',
    });
    expect(scenarioSteps('DELAYED', 'GHN', 1000).at(-1)?.eventCode).toBe(
      'SLA_BREACH',
    );
  });
});
