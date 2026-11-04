import 'reflect-metadata';

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type ArmResult,
  type ExperimentConfig,
  runArm,
  seededRandom,
  synthesizeConfig,
} from './fefo-experiment';

const toy: ExperimentConfig = {
  seed: 1,
  // The horizon stops after the soon-expiring lot would have been swept, before the
  // longer-dated lot reaches its own expiry, so the two arms differ only by selection order.
  horizonDays: 5,
  skus: [
    {
      sku: 'SKU-EXP-TOY',
      trackExpiry: true,
      minOutboundDays: 0,
      // Receipt order and expiry order are deliberately reversed for this scenario.
      lots: [
        {
          lotCode: 'EARLY-RECEIPT-LATE-EXPIRY',
          receivedDay: 0,
          expiryDay: 10,
          qty: 5,
        },
        {
          lotCode: 'LATE-RECEIPT-EARLY-EXPIRY',
          receivedDay: 2,
          expiryDay: 3,
          qty: 5,
        },
      ],
      arrivals: [],
      demand: [0, 0, 5, 0, 0],
    },
  ],
};

describe('SS-1152 FEFO vs FIFO write-off simulation', () => {
  it('matches hand-computed totals when receipt order and expiry order differ', () => {
    const fefo = runArm(toy, 'FEFO');
    const fifo = runArm(toy, 'FIFO');
    // FEFO consumes the soon-expiring lot first: nothing is written off.
    expect(fefo.totals).toEqual({
      openingUnits: 10,
      receivedUnits: 0,
      fulfilledUnits: 5,
      unfulfilledUnits: 0,
      expiredUnits: 0,
      endingEligibleUnits: 5,
      endingExpiredUnits: 0,
    });
    // FIFO follows receipt order, so the early-receipt lot is used and the late lot expires.
    expect(fifo.totals).toEqual({
      openingUnits: 10,
      receivedUnits: 0,
      fulfilledUnits: 5,
      unfulfilledUnits: 0,
      expiredUnits: 5,
      endingEligibleUnits: 0,
      endingExpiredUnits: 0,
    });
  });

  it('never allocates an opening lot before its receipt day (timeline oracle)', () => {
    // Every opening lot is received on or after day 2; demand on day 0/1 must be unmet, not
    // silently filled from stock that has not physically arrived yet.
    const timeline: ExperimentConfig = {
      seed: 9,
      horizonDays: 5,
      skus: [
        {
          sku: 'SKU-TIMELINE',
          trackExpiry: true,
          minOutboundDays: 0,
          lots: [
            { lotCode: 'D2', receivedDay: 2, expiryDay: 20, qty: 5 },
            { lotCode: 'D4', receivedDay: 4, expiryDay: 30, qty: 5 },
          ],
          arrivals: [],
          demand: [4, 4, 1, 1, 1],
        },
      ],
    };
    for (const order of ['FEFO', 'FIFO'] as const) {
      const result = runArm(timeline, order);
      // Day 0 and day 1 demand (8 units) cannot be served before any lot arrives.
      expect(result.totals.unfulfilledUnits).toBeGreaterThanOrEqual(8);
      expect(
        result.bySku['SKU-TIMELINE']?.unfulfilledUnits,
      ).toBeGreaterThanOrEqual(8);
      // 10 units received, 8 units of later demand exist but only 3 remain after day 0/1 demand.
      expect(
        result.totals.fulfilledUnits + result.totals.unfulfilledUnits,
      ).toBe(11);
    }
  });

  it('records shortage explicitly instead of dropping demand', () => {
    const shortage: ExperimentConfig = {
      seed: 2,
      horizonDays: 3,
      skus: [
        {
          sku: 'SKU-SHORT',
          trackExpiry: false,
          minOutboundDays: 0,
          lots: [{ lotCode: 'ONLY', receivedDay: 0, expiryDay: null, qty: 2 }],
          arrivals: [],
          demand: [5, 0, 1],
        },
      ],
    };
    const result = runArm(shortage, 'FEFO');
    expect(result.totals.fulfilledUnits).toBe(2);
    expect(result.totals.unfulfilledUnits).toBe(4);
    expect(result.totals.endingEligibleUnits).toBe(0);
  });

  it('never sells a lot that fails the minimum shelf-life policy', () => {
    const minShelf: ExperimentConfig = {
      seed: 3,
      horizonDays: 4,
      skus: [
        {
          sku: 'SKU-MIN-SHELF',
          trackExpiry: true,
          minOutboundDays: 5,
          lots: [
            { lotCode: 'TOO-SHORT', receivedDay: 0, expiryDay: 2, qty: 5 },
            { lotCode: 'LONG-ENOUGH', receivedDay: 0, expiryDay: 20, qty: 5 },
          ],
          arrivals: [],
          demand: [3, 0, 0, 0],
        },
      ],
    };
    const result = runArm(minShelf, 'FEFO');
    expect(result.bySku['SKU-MIN-SHELF']?.fulfilledUnits).toBe(3);
    expect(result.bySku['SKU-MIN-SHELF']?.expiredUnits).toBe(5);
  });

  it('is deterministic and never mutates the shared configuration', () => {
    const config = synthesizeConfig(20261103);
    const snapshot = JSON.stringify(config);
    const first = runArm(config, 'FEFO');
    const replay = runArm(config, 'FEFO');
    expect(replay).toEqual(first);
    expect(JSON.stringify(config)).toBe(snapshot);
    expect(runArm(config, 'FIFO')).not.toEqual(first as ArmResult);
  });

  it('keeps conservation for every randomized dataset in the seed matrix', () => {
    const seeds = [7, 11, 23, 42, 1301];
    for (const seed of seeds) {
      const config = synthesizeConfig(seed);
      for (const order of ['FEFO', 'FIFO'] as const) {
        const result = runArm(config, order);
        expect(result.totals.openingUnits + result.totals.receivedUnits).toBe(
          result.totals.fulfilledUnits +
            result.totals.expiredUnits +
            result.totals.endingEligibleUnits +
            result.totals.endingExpiredUnits,
        );
      }
    }
  });

  it('scales to at least 10 000 simulated orders without losing conservation', () => {
    const random = seededRandom(20261103);
    const skus = [];
    for (let index = 0; index < 6; index += 1)
      skus.push({
        sku: `SKU-10K-${index}`,
        trackExpiry: index !== 5,
        minOutboundDays: 0,
        lots: [0, 1, 2, 3, 4].map((lot) => ({
          lotCode: `L10K-${index}-${lot}`,
          receivedDay: lot * 3,
          expiryDay: index === 5 ? null : lot * 3 + 6 + lot,
          qty: 2500,
        })),
        arrivals: [],
        demand: Array.from({ length: 2500 }, () => (random() < 0.2 ? 0 : 1)),
      });
    const result = runArm({ seed: 20261103, horizonDays: 2500, skus }, 'FEFO');
    const orders =
      result.totals.fulfilledUnits + result.totals.unfulfilledUnits;
    expect(orders).toBeGreaterThanOrEqual(10_000);
    expect(result.totals.openingUnits + result.totals.receivedUnits).toBe(
      result.totals.fulfilledUnits +
        result.totals.expiredUnits +
        result.totals.endingEligibleUnits +
        result.totals.endingExpiredUnits,
    );
  });

  if (process.env['FEFO_EXPERIMENT_ARTIFACTS'] === '1')
    it('writes reproducible raw results for the committed seed matrix', () => {
      const outDir =
        process.env['FEFO_EXPERIMENT_OUT'] ?? 'dist/fefo-experiment';
      mkdirSync(outDir, { recursive: true });
      const seeds = [7, 11, 23, 42, 1301, 20261103];
      const rows: string[] = [
        'seed,sku,order,opening,received,fulfilled,unfulfilled,expired,endingEligible,endingExpired',
      ];
      const summary: Record<string, unknown>[] = [];
      for (const seed of seeds) {
        const config = synthesizeConfig(seed);
        const arms = {
          FEFO: runArm(config, 'FEFO'),
          FIFO: runArm(config, 'FIFO'),
        };
        for (const [order, arm] of Object.entries(arms))
          for (const [sku, totals] of Object.entries(arm.bySku))
            rows.push(
              [
                seed,
                sku,
                order,
                totals.openingUnits,
                totals.receivedUnits,
                totals.fulfilledUnits,
                totals.unfulfilledUnits,
                totals.expiredUnits,
                totals.endingEligibleUnits,
                totals.endingExpiredUnits,
              ].join(','),
            );
        summary.push({
          seed,
          horizonDays: config.horizonDays,
          fefo: arms.FEFO.totals,
          fifo: arms.FIFO.totals,
          expiredUnitsDelta:
            arms.FEFO.totals.expiredUnits - arms.FIFO.totals.expiredUnits,
          fillRate: {
            fefo:
              arms.FEFO.totals.fulfilledUnits /
              (arms.FEFO.totals.fulfilledUnits +
                arms.FEFO.totals.unfulfilledUnits),
            fifo:
              arms.FIFO.totals.fulfilledUnits /
              (arms.FIFO.totals.fulfilledUnits +
                arms.FIFO.totals.unfulfilledUnits),
          },
        });
      }
      writeFileSync(
        join(outDir, 'fefo-experiment-results.csv'),
        rows.join('\n') + '\n',
      );
      writeFileSync(
        join(outDir, 'fefo-experiment-results.json'),
        // Deterministic artifact: wall-clock timestamps live in the runner report, not here.
        JSON.stringify({ seeds, summary }, null, 2),
      );
      expect(summary).toHaveLength(seeds.length);
    });
});
