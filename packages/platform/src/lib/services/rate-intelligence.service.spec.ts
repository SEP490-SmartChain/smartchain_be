import { RateIntelligenceService } from './rate-intelligence.service';

const serviceOption = {
  id: 'service-id',
  carrierId: 'carrier-id',
  carrierCode: 'GHTK',
  serviceCode: 'EXPRESS',
  active: true,
};

function csvRow(overrides: Record<string, string> = {}) {
  return {
    serviceCode: 'EXPRESS',
    originZone: 'HN',
    destZone: 'HCM',
    receiverArea: 'WARD',
    weightMinG: '0',
    weightMaxG: '500',
    baseWeightG: '500',
    basePriceVnd: '30000',
    stepWeightG: '500',
    stepPriceVnd: '5000',
    vatIncluded: 'true',
    effectiveFrom: '2025-12-01T00:00:00+07:00',
    ...overrides,
  };
}

function toCsv(rows: Array<Record<string, string>>) {
  const headers = Object.keys(rows[0] ?? csvRow());
  return [
    headers.join(','),
    ...rows.map((row) => headers.map((header) => row[header] ?? '').join(',')),
  ].join('\n');
}

describe('RateIntelligenceService.previewCsv', () => {
  const service = new RateIntelligenceService({} as never);

  it('accepts a valid contract snapshot without calculating a competing live freight quote', () => {
    const result = service.previewCsv(toCsv([csvRow()]), 'GHTK', true, [
      serviceOption,
    ]);

    expect(result).toMatchObject({
      source: 'CONTRACT_IMPORT',
      isSample: true,
      rowCount: 1,
      validCount: 1,
      issues: [],
    });
    expect(result.rows[0]).toMatchObject({
      receiverArea: 'WARD',
      weightMinG: 0,
      weightMaxG: 500,
      baseWeightG: 500,
      basePriceVnd: '30000',
      stepWeightG: 500,
    });
  });

  it('rejects duplicate route, weight, and effective-date rows before import', () => {
    const result = service.previewCsv(
      toCsv([csvRow(), csvRow()]),
      'GHTK',
      false,
      [serviceOption],
    );

    expect(result.validCount).toBe(1);
    expect(result.issues).toContainEqual(
      expect.objectContaining({ row: 3, field: 'row' }),
    );
    expect(result.rows).toEqual([]);
  });

  it('reports out-of-range fields and service codes not configured for the selected carrier', () => {
    const result = service.previewCsv(
      toCsv([
        csvRow({ serviceCode: 'UNKNOWN', weightMaxG: '0', basePriceVnd: '-1' }),
      ]),
      'GHTK',
      true,
      [serviceOption],
    );

    expect(result.validCount).toBe(0);
    expect(result.issues.map((issue) => issue.field)).toEqual(
      expect.arrayContaining(['serviceCode', 'weightMaxG', 'basePriceVnd']),
    );
  });

  it('rejects calendar dates that JavaScript would otherwise normalize', () => {
    const result = service.previewCsv(
      toCsv([csvRow({ effectiveFrom: '2025-02-30T00:00:00Z' })]),
      'GHTK',
      true,
      [serviceOption],
    );

    expect(result.validCount).toBe(0);
    expect(result.issues).toContainEqual(
      expect.objectContaining({ row: 2, field: 'effectiveFrom' }),
    );
  });
});
