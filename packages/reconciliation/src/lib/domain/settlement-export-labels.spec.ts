import {
  SETTLEMENT_EXPORT_LABELS,
  settlementExportLanguage,
} from './settlement-export-labels';

describe('settlement export labels', () => {
  it.each([
    ['en', 'en'],
    ['en-US', 'en'],
    ['vi', 'vi'],
    ['fr', 'vi'],
    [undefined, 'vi'],
  ])('resolves the requested language %s to %s', (requested, expected) => {
    expect(settlementExportLanguage(requested)).toBe(expected);
  });

  it('defines the same keys in Vietnamese and English', () => {
    const { vi, en } = SETTLEMENT_EXPORT_LABELS;
    for (const group of ['columns', 'statuses', 'discrepancies'] as const)
      expect(Object.keys(en[group]).sort()).toEqual(
        Object.keys(vi[group]).sort(),
      );
  });
});
