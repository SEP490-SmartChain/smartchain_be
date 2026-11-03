import { packedMoney } from './parcel-money';
describe('Packed parcel financial evidence', () => {
  const children = [
    { id: 'a', sequence_no: 1, cod_vnd: '50000', item_value_vnd: '10000' },
    { id: 'b', sequence_no: 2, cod_vnd: '33000', item_value_vnd: '10000' },
    { id: 'c', sequence_no: 3, cod_vnd: '33000', item_value_vnd: '10000' },
  ];
  it('keeps allocated COD including buyer freight once and apportions declared remainder to first parcel', () => {
    expect(packedMoney(children, 'a', '101000', '15000', '100001')).toEqual({
      codVnd: '50000',
      declaredValueVnd: '33335',
    });
    expect(packedMoney(children, 'b', '101000', '15000', '100001')).toEqual({
      codVnd: '33000',
      declaredValueVnd: '33333',
    });
  });
  it('rejects incomplete child allocation before any carrier call', () => {
    expect(() =>
      packedMoney(children.slice(0, 2), 'a', '101000', '15000', '0'),
    ).toThrow('COD_CONSERVATION_REQUIRED');
  });
  it('preserves optional declaration off', () =>
    expect(
      packedMoney(children, 'b', '101000', '15000', '0').declaredValueVnd,
    ).toBe('0'));
  it('does not round large VND through JS numbers', () => {
    expect(
      packedMoney(
        [
          {
            id: 'a',
            sequence_no: 1,
            cod_vnd: '9007199254740993',
            item_value_vnd: '1',
          },
        ],
        'a',
        '9007199254740993',
        '0',
        '9007199254740993',
      ),
    ).toEqual({
      codVnd: '9007199254740993',
      declaredValueVnd: '9007199254740993',
    });
  });
  it('rejects a nonzero declaration without value allocation evidence', () =>
    expect(() =>
      packedMoney(
        [{ id: 'a', sequence_no: 1, cod_vnd: '0', item_value_vnd: '0' }],
        'a',
        '0',
        '0',
        '1',
      ),
    ).toThrow('DECLARED_VALUE_ALLOCATION_REQUIRED'));
});
