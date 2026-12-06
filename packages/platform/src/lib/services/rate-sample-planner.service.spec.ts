import type { PrismaService } from '@orca/db';

import { RateSamplePlannerService } from './rate-sample-planner.service';

const carrierId = '00000000-0000-4000-8000-000000000201';
const serviceId = '00000000-0000-4000-8000-000000000202';
const daNangWarehouseId = '00000000-0000-4000-8000-000000000203';
const inactiveWarehouseId = '00000000-0000-4000-8000-000000000204';

interface AccountRow {
  carrierId: string;
  warehouseId: string;
}

/**
 * Mirrors the database policy: under `carrier.read` the SYSTEM principal cannot see warehouses,
 * so a carrier account query that filters through the `orcaWarehouse` relation returns no rows.
 */
function setup(accounts: readonly AccountRow[]) {
  const createdRows: Array<Record<string, unknown>> = [];
  const db = {
    withSystemJobContext: jest.fn(
      async (
        _scope: string,
        action: string,
        run: (tx: unknown) => Promise<unknown>,
      ) =>
        run({
          rateSamplePlannerConfig: {
            findUnique: async () => ({
              id: 'default',
              fallbackWeightPointsG: [500, 1000],
              defaultRoutes: [],
              thresholdOffsetsG: [1],
              historyLookbackDays: 30,
              maxHistoryGroups: 100,
              maxSamplesPerWarehouse: 200,
              maxSamplesPerCarrier: 500,
              maxTotalSamples: 10000,
              defaultLengthCm: 10,
              defaultWidthCm: 10,
              defaultHeightCm: 10,
              version: 1,
            }),
          },
          warehouse: {
            findMany: async () =>
              action === 'warehouse.read'
                ? [
                    {
                      id: daNangWarehouseId,
                      provinceCode: '48',
                      wardCode: '20285',
                      region: 'CENTRAL',
                    },
                  ]
                : [],
          },
          adminDivision: {
            findMany: async () => [
              {
                code: '48',
                parentCode: null,
                type: 'PROVINCE',
                name: 'Đà Nẵng',
              },
              {
                code: '01',
                parentCode: null,
                type: 'PROVINCE',
                name: 'Hà Nội',
              },
              {
                code: '20285',
                parentCode: '48',
                type: 'WARD',
                name: 'Phường Ngũ Hành Sơn',
              },
              {
                code: '00004',
                parentCode: '01',
                type: 'WARD',
                name: 'Phường Ba Đình',
              },
            ],
          },
          carrierService: {
            findMany: async () => [
              { id: serviceId, carrierId, maxWeightG: null },
            ],
          },
          carrierZone: {
            findMany: async () => [
              {
                carrierId,
                fromProvince: '48',
                toProvince: '48',
                zone: 'NOI_TINH',
              },
              {
                carrierId,
                fromProvince: '48',
                toProvince: '01',
                zone: 'LIEN_MIEN',
              },
            ],
          },
          carrierAccount: {
            findMany: async (args: { where: Record<string, unknown> }) =>
              action === 'carrier.read' && !('orcaWarehouse' in args.where)
                ? accounts
                : [],
          },
          order: { findMany: async () => [] },
          fulfillmentOrder: { findMany: async () => [] },
          rateQuoteObservation: { findMany: async () => [] },
          rateCollectionScenario: {
            findMany: async () => [],
            createMany: async (args: {
              data: Array<Record<string, unknown>>;
            }) => {
              createdRows.push(...args.data);
              return { count: args.data.length };
            },
            updateMany: async () => ({ count: 0 }),
          },
          $executeRaw: async () => 0,
        }),
    ),
  };
  const planner = new RateSamplePlannerService(db as unknown as PrismaService);
  return { planner, createdRows };
}

describe('RateSamplePlannerService.ensureGenerated', () => {
  it('creates scenarios for a newly added warehouse when its carrier account is connected', async () => {
    const { planner, createdRows } = setup([
      { carrierId, warehouseId: daNangWarehouseId },
    ]);

    const result = await planner.ensureGenerated();

    expect(result.generated).toBeGreaterThan(0);
    expect(createdRows.length).toBe(result.generated);
    expect(
      createdRows.every(
        (row) =>
          row['originWarehouseId'] === daNangWarehouseId &&
          row['carrierId'] === carrierId,
      ),
    ).toBe(true);
  });

  it('returns no scenarios when the only connected account belongs to a warehouse outside the platform list', async () => {
    const { planner, createdRows } = setup([
      { carrierId, warehouseId: inactiveWarehouseId },
    ]);

    const result = await planner.ensureGenerated();

    expect(result.generated).toBe(0);
    expect(createdRows).toEqual([]);
  });
});
