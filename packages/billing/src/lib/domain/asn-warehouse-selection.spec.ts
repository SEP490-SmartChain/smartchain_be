import { ConfigService } from '@nestjs/config';

import {
  isValidSelectionForPlan,
  normalizeIncomingSelectionForReplay,
  normalizeSelectionForPlan,
  readStoredAsnWarehouseSelection,
  sameWarehouseSelection,
  warehouseSelectionEnabled,
} from './asn-warehouse-selection';

const whA = '00000400-0000-4000-8000-000000000001';
const whB = '00000400-0000-4000-8000-000000000002';
const whC = '00000400-0000-4000-8000-000000000003';
const whD = '00000400-0000-4000-8000-000000000004';

describe('asn-warehouse-selection domain rules', () => {
  it('defaults warehouseSelectionEnabled to false and enables only on "true"', () => {
    expect(warehouseSelectionEnabled(undefined)).toBe(false);
    expect(warehouseSelectionEnabled(new ConfigService({}))).toBe(false);
    expect(
      warehouseSelectionEnabled(
        new ConfigService({ COMMERCIAL_WAREHOUSE_SELECTION_ENABLED: 'false' }),
      ),
    ).toBe(false);
    expect(
      warehouseSelectionEnabled(
        new ConfigService({ COMMERCIAL_WAREHOUSE_SELECTION_ENABLED: 'true' }),
      ),
    ).toBe(true);
  });

  it('normalizes, lowercases, and sorts UUIDs while rejecting empty/duplicate/invalid entries', () => {
    expect(normalizeIncomingSelectionForReplay(undefined)).toBeNull();
    expect(
      normalizeIncomingSelectionForReplay([whB.toUpperCase(), whA]),
    ).toEqual({
      version: 1,
      warehouseIds: [whA, whB],
    });
    expect(() => normalizeIncomingSelectionForReplay([])).toThrow(
      expect.objectContaining({
        code: 'COMMERCIAL.INVALID_WAREHOUSE_SELECTION',
      }),
    );
    expect(() =>
      normalizeIncomingSelectionForReplay([whA, whA.toUpperCase()]),
    ).toThrow(
      expect.objectContaining({
        code: 'COMMERCIAL.INVALID_WAREHOUSE_SELECTION',
      }),
    );
    expect(() => normalizeIncomingSelectionForReplay(['not-a-uuid'])).toThrow(
      expect.objectContaining({
        code: 'COMMERCIAL.INVALID_WAREHOUSE_SELECTION',
      }),
    );
  });

  it('enforces exact 1 warehouse for BASIC and 1-3 for STANDARD', () => {
    expect(normalizeSelectionForPlan([whA], 'BASIC', 1, true)).toEqual({
      version: 1,
      warehouseIds: [whA],
    });
    expect(() =>
      normalizeSelectionForPlan([whA, whB], 'BASIC', 1, true),
    ).toThrow(
      expect.objectContaining({
        code: 'COMMERCIAL.INVALID_WAREHOUSE_SELECTION',
      }),
    );

    expect(normalizeSelectionForPlan([whB, whA], 'STANDARD', 3, true)).toEqual({
      version: 1,
      warehouseIds: [whA, whB],
    });
    expect(
      normalizeSelectionForPlan([whC, whA, whB], 'STANDARD', 3, true),
    ).toEqual({
      version: 1,
      warehouseIds: [whA, whB, whC],
    });
    expect(() =>
      normalizeSelectionForPlan([whA, whB, whC, whD], 'STANDARD', 3, true),
    ).toThrow(
      expect.objectContaining({
        code: 'COMMERCIAL.INVALID_WAREHOUSE_SELECTION',
      }),
    );
    expect(() =>
      normalizeSelectionForPlan([whA], 'ENTERPRISE', 10, false),
    ).toThrow(
      expect.objectContaining({
        code: 'COMMERCIAL.INVALID_WAREHOUSE_SELECTION',
      }),
    );
    expect(normalizeSelectionForPlan(undefined, 'BASIC', 1, false)).toBeNull();
    expect(() =>
      normalizeSelectionForPlan(undefined, 'BASIC', 1, true),
    ).toThrow(
      expect.objectContaining({
        code: 'COMMERCIAL.INVALID_WAREHOUSE_SELECTION',
      }),
    );
  });

  it('parses strictly stored canonical selections and compares sets', () => {
    expect(readStoredAsnWarehouseSelection(null)).toBeNull();
    expect(
      readStoredAsnWarehouseSelection({ version: 2, warehouseIds: [whA] }),
    ).toBeNull();
    expect(
      readStoredAsnWarehouseSelection({ version: 1, warehouseIds: [whB, whA] }),
    ).toBeNull();
    expect(
      readStoredAsnWarehouseSelection({ version: 1, warehouseIds: [whA, whA] }),
    ).toBeNull();
    const parsed = readStoredAsnWarehouseSelection({
      version: 1,
      warehouseIds: [whA, whB],
    });
    expect(parsed).toEqual({ version: 1, warehouseIds: [whA, whB] });
    expect(isValidSelectionForPlan(parsed, 'BASIC', 1)).toBe(false);
    expect(isValidSelectionForPlan(parsed, 'STANDARD', 3)).toBe(true);
    expect(
      sameWarehouseSelection(parsed, { version: 1, warehouseIds: [whA, whB] }),
    ).toBe(true);
    expect(
      sameWarehouseSelection(parsed, { version: 1, warehouseIds: [whA] }),
    ).toBe(false);
    expect(sameWarehouseSelection(null, null)).toBe(true);
    expect(sameWarehouseSelection(parsed, null)).toBe(false);
  });
});
