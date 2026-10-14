import 'reflect-metadata';

import {
  isAllocatable,
  meetsInboundShelfLife,
  planFefo,
  type AllocationCandidate,
} from './fefo-plan';

const day = 86_400_000;
const today = Date.parse('2026-10-10');
const date = (offset: number) =>
  new Date(today + offset * day).toISOString().slice(0, 10);
const base: AllocationCandidate = {
  id: '00000000-0000-4000-8000-000000000001',
  lotId: '00000000-0000-4000-8000-000000000001',
  binId: '00000000-0000-4000-8000-000000000001',
  availableQty: 1,
  expiresOn: date(30),
  firstReceivedAt: new Date(today),
  trackExpiry: true,
  lotStatus: 'SELLABLE',
  stockState: 'SELLABLE',
  activePosition: true,
  storageZone: true,
  minOutboundDays: 30,
  localDate: date(0),
};

describe('SS-1306 eligibility and FEFO/FIFO', () => {
  it('includes the 30-day boundary, excludes 29 days and blocked/unmapped positions', () => {
    expect(isAllocatable(base)).toBe(true);
    expect(isAllocatable({ ...base, expiresOn: date(29) })).toBe(false);
    for (const lotStatus of [
      'QUARANTINE',
      'RECALLED',
      'EXPIRED',
      'NEAR_EXPIRY_LOCKED',
    ])
      expect(isAllocatable({ ...base, lotStatus })).toBe(false);
    expect(isAllocatable({ ...base, activePosition: false })).toBe(false);
    expect(isAllocatable({ ...base, storageZone: false })).toBe(false);
    expect(isAllocatable({ ...base, stockState: 'RECEIVING' })).toBe(false);
    expect(isAllocatable({ ...base, expiresOn: null })).toBe(false);
    expect(
      isAllocatable({ ...base, trackExpiry: false, expiresOn: null }),
    ).toBe(true);
  });

  it('never allocates a lot expiring today when the configured minimum is zero', () => {
    expect(
      isAllocatable({
        ...base,
        expiresOn: base.localDate,
        minOutboundDays: 0,
      }),
    ).toBe(false);
  });

  it('accepts exactly 50% inbound shelf life, quarantines below it, and supports entered expiry', () => {
    const input = {
      expiresOn: new Date(date(50)),
      manufacturedOn: null,
      shelfLifeDays: 100,
      localDate: date(0),
      minimumPct: 50,
    };
    expect(meetsInboundShelfLife(input)).toBe(true);
    expect(
      meetsInboundShelfLife({ ...input, expiresOn: new Date(date(49)) }),
    ).toBe(false);
    expect(
      meetsInboundShelfLife({
        ...input,
        manufacturedOn: new Date(date(-50)),
        shelfLifeDays: null,
      }),
    ).toBe(true);
    expect(() => meetsInboundShelfLife({ ...input, expiresOn: null })).toThrow(
      expect.objectContaining({ code: 'INVENTORY.MISSING_EXPIRY' }),
    );
    expect(() =>
      meetsInboundShelfLife({ ...input, shelfLifeDays: null }),
    ).toThrow(expect.objectContaining({ code: 'INVENTORY.MISSING_EXPIRY' }));
  });

  it('matches an independent unit-level oracle on 10,000 randomized orders and more than 10,000 lots', () => {
    let seed = 1306;
    const random = (max: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % max;
    };
    let lotCount = 0;
    let successfulOrders = 0;
    let expiryOrders = 0;
    const states = [
      'SELLABLE',
      'NEAR_EXPIRY',
      'QUARANTINE',
      'RECALLED',
      'EXPIRED',
    ];
    for (let order = 0; order < 10_000; order++) {
      const expiry = random(2) === 1;
      if (expiry) expiryOrders++;
      const lots: AllocationCandidate[] = [];
      for (let index = 0, count = 2 + random(15); index < count; index++) {
        const uuid = (order * 20 + index + 1).toString(16).padStart(12, '0');
        lots.push({
          ...base,
          id: `00000000-0000-4000-8000-${uuid}`,
          lotId: `00000000-0000-4000-8000-${uuid}`,
          expiresOn: expiry ? date(random(4) * 15) : null,
          firstReceivedAt: new Date(today - random(4) * day),
          availableQty: 1 + random(4),
          trackExpiry: expiry,
          lotStatus: states[random(states.length)] ?? 'RECALLED',
          stockState: random(5) === 0 ? 'QUARANTINE' : 'SELLABLE',
          activePosition: random(7) !== 0,
          storageZone: random(9) !== 0,
        });
      }
      lotCount += lots.length;
      // Oracle enumerates physical units, excludes invalid sources directly, then sorts tuple keys.
      // It does not call the production eligibility function or planner to derive its expected result.
      const units = lots
        .flatMap((row) => {
          if (
            !row.activePosition ||
            !row.storageZone ||
            row.stockState !== 'SELLABLE' ||
            (row.lotStatus !== 'SELLABLE' && row.lotStatus !== 'NEAR_EXPIRY') ||
            (expiry && (!row.expiresOn || row.expiresOn < date(30)))
          )
            return [];
          return Array.from({ length: row.availableQty }, () => ({
            id: row.id,
            key: [
              expiry ? (row.expiresOn ?? '') : '',
              row.firstReceivedAt.toISOString(),
              row.lotId,
              row.id,
            ].join('/'),
          }));
        })
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const qty = 1 + random(10);
      const eligible = lots.filter(isAllocatable);
      if (units.length < qty) {
        expect(() => planFefo(eligible, qty, expiry)).toThrow(
          expect.objectContaining({ code: 'INVENTORY.INSUFFICIENT_STOCK' }),
        );
      } else {
        successfulOrders++;
        const result = planFefo(eligible, qty, expiry);
        expect(
          result.flatMap((row) =>
            Array.from({ length: row.qty }, () => row.id),
          ),
        ).toEqual(units.slice(0, qty).map((unit) => unit.id));
        expect(
          result.every((row) => row.qty > 0 && row.qty <= row.availableQty),
        ).toBe(true);
        expect(result.reduce((sum, row) => sum + row.qty, 0)).toBe(qty);
        expect(planFefo([...eligible].reverse(), qty, expiry)).toEqual(result);
      }
    }
    expect(lotCount).toBeGreaterThan(10_000);
    expect(successfulOrders).toBeGreaterThan(100);
    expect(expiryOrders).toBeGreaterThan(1000);
    expect(expiryOrders).toBeLessThan(9000);
    process.stdout.write(
      JSON.stringify({
        task: 'SS-1306',
        seed: 1306,
        orders: 10000,
        lots: lotCount,
        successfulOrders,
        expiryOrders,
        oracle: 'individual-unit-tuples',
      }) + '\n',
    );
  });
});
