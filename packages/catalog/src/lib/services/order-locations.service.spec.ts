import {
  matchOrderLocations,
  type OrderLocation,
} from './order-locations.service';

describe('matchOrderLocations', () => {
  const locations: OrderLocation[] = [
    { code: '21289', name: 'Xã Sơn Hà', type: 'WARD', parentCode: '51' },
    { code: '21292', name: 'Xã Sơn Hạ', type: 'WARD', parentCode: '51' },
  ];
  it('selects the accented official ward rather than merging different wards', () => {
    expect(matchOrderLocations(locations, 'Sơn Hà')).toEqual([locations[0]]);
    expect(
      matchOrderLocations(locations, ' Xã Sơn Hạ '.normalize('NFD')),
    ).toEqual([locations[1]]);
  });
  it('keeps ambiguous accentless names unresolved and accepts a unique accentless match', () => {
    expect(matchOrderLocations(locations, 'son ha')).toHaveLength(2);
    expect(matchOrderLocations(locations.slice(0, 1), 'son ha')).toEqual([
      locations[0],
    ]);
  });
});
