import 'reflect-metadata';
import { AllocationSimulationService } from './allocation-simulation.service';

const item = (productId = 'SKU-RICE') => ({
  productId,
  qty: 10,
  unitValueVnd: '10000',
  trackExpiry: true,
  minOutboundDays: 7,
  active: true,
});
const warehouse = (id = 'WH-HN', province = '01', region = 'NORTH') => ({
  id,
  province,
  region,
  eligible: true,
  estimatedFreightVnd: '25000',
});
const position = (override: Record<string, unknown> = {}) => ({
  id: 'stock-1',
  warehouseId: 'WH-HN',
  productId: 'SKU-RICE',
  lotId: 'LOT-1',
  binId: 'BIN-1',
  availableQty: 10,
  expiresOn: '2026-12-01',
  receivedOn: '2026-10-01',
  lotStatus: 'SELLABLE',
  stockState: 'SELLABLE',
  activePosition: true,
  storageZone: true,
  ...override,
});
const scenario = (override: Record<string, unknown> = {}) => ({
  asOf: '2026-10-26',
  destinationProvince: '01',
  destinationRegion: 'NORTH',
  items: [item()],
  warehouses: [warehouse()],
  stock: [position()],
  codVnd: '100000',
  buyerFreightVnd: '0',
  splitPenaltyVnd: '0',
  expiryRiskVndPerUnitDay: '0',
  ...override,
});
const service = new AllocationSimulationService();

describe('AllocationSimulationService.preview', () => {
  it('plans from the snapshot without mutating it or needing a database', () => {
    const input = scenario();
    const before = JSON.stringify(input);
    const result = service.preview(input, 'NEAREST_WAREHOUSE');
    expect(result).toMatchObject({
      basis: 'SIMULATED_INPUT',
      status: 'PLANNED',
      parcels: [
        {
          warehouseId: 'WH-HN',
          codVnd: '100000',
          lines: [
            {
              qty: 10,
              lots: [{ stockId: 'stock-1', lotId: 'LOT-1', qty: 10 }],
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(input)).toBe(before);
  });
  it('prefers one sufficient warehouse over a nearer partial warehouse', () => {
    const result = service.preview(
      scenario({
        warehouses: [warehouse(), warehouse('WH-DN', '48', 'CENTRAL')],
        stock: [
          position({ availableQty: 5 }),
          position({
            id: 'stock-2',
            warehouseId: 'WH-DN',
            lotId: 'LOT-2',
            availableQty: 10,
          }),
        ],
      }),
      'NEAREST_WAREHOUSE',
    );
    expect(result.parcels.map((row) => row.warehouseId)).toEqual(['WH-DN']);
  });
  it('splits two warehouses and conserves item quantity, COD and freight residual', () => {
    const result = service.preview(
      scenario({
        warehouses: [warehouse(), warehouse('WH-DN', '48', 'CENTRAL')],
        stock: [
          position({ availableQty: 6 }),
          position({
            id: 'stock-2',
            warehouseId: 'WH-DN',
            lotId: 'LOT-2',
            availableQty: 4,
          }),
        ],
        codVnd: '120000',
        buyerFreightVnd: '20000',
      }),
      'NEAREST_WAREHOUSE',
    );
    expect(result.parcels.map((row) => row.codVnd)).toEqual(['80000', '40000']);
    expect(
      result.parcels
        .flatMap((row) => row.lines)
        .reduce((sum, row) => sum + row.qty, 0),
    ).toBe(10);
  });
  it('returns BACKORDER with no partial plan when network stock is insufficient', () => {
    const result = service.preview(
      scenario({ stock: [position({ availableQty: 9 })] }),
      'NEAREST_WAREHOUSE',
    );
    expect(result).toMatchObject({
      status: 'BACKORDER',
      parcels: [],
      reason: 'INSUFFICIENT_ELIGIBLE_STOCK',
    });
  });
  it('requires manual review when fulfilling the order needs four warehouses', () => {
    const warehouses = ['A', 'B', 'C', 'D'].map((id) => warehouse(id));
    const stock = warehouses.map((row, index) =>
      position({
        id: 'stock-' + index,
        warehouseId: row.id,
        lotId: 'lot-' + index,
        availableQty: 1,
      }),
    );
    expect(
      service.preview(
        scenario({ items: [{ ...item(), qty: 4 }], warehouses, stock }),
        'NEAREST_WAREHOUSE',
      ),
    ).toMatchObject({
      status: 'MANUAL_REVIEW',
      reason: 'PARCEL_LIMIT',
      parcels: [],
    });
  });
  it('uses FEFO with stable lot ties, and FIFO when expiry tracking is disabled', () => {
    const stock = [
      position({ id: 'newer', expiresOn: '2026-12-01', availableQty: 10 }),
      position({
        id: 'older-expiry',
        lotId: 'LOT-2',
        expiresOn: '2026-11-03',
        receivedOn: '2026-10-20',
        availableQty: 10,
      }),
    ];
    expect(
      service.preview(scenario({ stock }), 'NEAREST_WAREHOUSE').parcels[0]
        ?.lines[0]?.lots[0]?.stockId,
    ).toBe('older-expiry');
    expect(
      service.preview(
        scenario({ stock, items: [{ ...item(), trackExpiry: false }] }),
        'NEAREST_WAREHOUSE',
      ).parcels[0]?.lines[0]?.lots[0]?.stockId,
    ).toBe('newer');
  });
  it('changes the warehouse preference for EXPIRY_FIRST while retaining feasible minimum split', () => {
    const value = scenario({
      warehouses: [warehouse(), warehouse('WH-DN', '48', 'CENTRAL')],
      stock: [
        position(),
        position({
          id: 'dn',
          warehouseId: 'WH-DN',
          lotId: 'DN',
          expiresOn: '2026-11-03',
        }),
      ],
    });
    expect(
      service.preview(value, 'NEAREST_WAREHOUSE').parcels[0]?.warehouseId,
    ).toBe('WH-HN');
    expect(service.preview(value, 'EXPIRY_FIRST').parcels[0]?.warehouseId).toBe(
      'WH-DN',
    );
  });
  it.each([
    { expiresOn: '2026-10-26' },
    { expiresOn: '2026-11-01' },
    { expiresOn: null },
    { lotStatus: 'RECALLED' },
    { lotStatus: 'QUARANTINE' },
    { stockState: 'QUARANTINE' },
    { stockState: 'RECEIVING' },
    { activePosition: false },
    { storageZone: false },
    { availableQty: 0 },
  ])('excludes ineligible stock %j', (override) => {
    expect(
      service.preview(
        scenario({ stock: [position(override)] }),
        'NEAREST_WAREHOUSE',
      ),
    ).toMatchObject({
      status: 'BACKORDER',
      lots: [{ eligible: false }],
      parcels: [],
    });
  });
  it('includes the exact outbound-days boundary and excludes inactive products/warehouses', () => {
    expect(
      service.preview(
        scenario({ stock: [position({ expiresOn: '2026-11-02' })] }),
        'NEAREST_WAREHOUSE',
      ).status,
    ).toBe('PLANNED');
    expect(
      service.preview(
        scenario({ items: [{ ...item(), active: false }] }),
        'NEAREST_WAREHOUSE',
      ).status,
    ).toBe('BACKORDER');
    expect(
      service.preview(
        scenario({ warehouses: [{ ...warehouse(), eligible: false }] }),
        'NEAREST_WAREHOUSE',
      ).status,
    ).toBe('BACKORDER');
  });
  it('selects the cheaper supplied estimate with bounded TOTAL_COST and reports missing cost inputs', () => {
    const value = scenario({
      warehouses: [
        warehouse(),
        {
          ...warehouse('WH-DN', '48', 'CENTRAL'),
          estimatedFreightVnd: '15000',
        },
      ],
      stock: [
        position(),
        position({ id: 'dn', warehouseId: 'WH-DN', lotId: 'DN' }),
      ],
    });
    expect(service.preview(value, 'TOTAL_COST')).toMatchObject({
      status: 'PLANNED',
      estimatedTotalVnd: '15000',
      globalOptimum: false,
      parcels: [{ warehouseId: 'WH-DN' }],
    });
    expect(
      service.preview(
        scenario({
          warehouses: [{ ...warehouse(), estimatedFreightVnd: null }],
        }),
        'TOTAL_COST',
      ),
    ).toMatchObject({
      status: 'MANUAL_REVIEW',
      reason: 'ALLOCATION_COST_INPUT_REQUIRED',
      parcels: [],
      estimatedTotalVnd: null,
    });
  });
  it.each([
    { asOf: '2026-02-30' },
    { tenantId: 'spoof' },
    { stock: [position({ actorScope: 'SYSTEM' })] },
    { items: [item(), item()] },
    { stock: [position(), position({ id: 'duplicate' })] },
    { stock: [position({ productId: 'UNKNOWN' })] },
    { stock: [position({ availableQty: -1 })] },
    { stock: [position({ receivedOn: '2026-10-27' })] },
    { warehouses: [warehouse(), warehouse()] },
    { codVnd: '001' },
    { buyerFreightVnd: '100001' },
    { items: [{ ...item(), qty: 0 }] },
    {
      stock: Array.from({ length: 201 }, (_, index) =>
        position({ id: String(index) }),
      ),
    },
  ])(
    'rejects malformed, ambiguous or authority-bearing snapshots %j',
    (override) => {
      expect(() =>
        service.preview(scenario(override), 'NEAREST_WAREHOUSE'),
      ).toThrow(expect.objectContaining({ code: 'RULES.INVALID_FACTS' }));
    },
  );
});
