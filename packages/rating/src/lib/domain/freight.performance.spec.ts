import 'reflect-metadata';
import { performance } from 'node:perf_hooks';
import { calculateFreight, laneFor } from './freight';

describe('Freight computation performance', () => {
  it('rates preloaded tariff scenarios with p95 below ten milliseconds', () => {
    const policy = {
      version: 1 as const,
      divisor: 5000,
      roundingGram: 500,
      returnFeeVnd: '13000',
      declaredValuePpm: 1000,
    };
    const band = {
      minWeightG: 0,
      maxWeightG: null,
      includedWeightG: 1000,
      stepWeightG: 500,
      basePriceVnd: '22000',
      stepPriceVnd: '5000',
    };
    const measure = {
      weightGram: 1000,
      lengthCm: '20',
      widthCm: '20',
      heightCm: '20',
    };
    const samples: number[] = [];
    for (let i = 0; i < 11000; i++) {
      const start = performance.now();
      laneFor('79', i % 2 ? '01' : '79', 'SOUTH', i % 2 ? 'NORTH' : 'SOUTH');
      calculateFreight(
        { ...measure, weightGram: 1000 + (i % 2000) },
        band,
        policy,
        i % 2 ? 'RETURN' : 'OUTBOUND',
        '1000000',
      );
      if (i >= 1000) samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[9500];
    if (p95 === undefined) throw new Error('No benchmark samples');
    console.info(
      JSON.stringify({
        benchmark: 'preloaded-freight-calculation',
        samples: samples.length,
        p50Ms: samples[5000],
        p95Ms: p95,
        p99Ms: samples[9900],
        excludes: 'database, Redis and HTTP',
      }),
    );
    expect(p95).toBeLessThan(10);
  }, 30000);
});
