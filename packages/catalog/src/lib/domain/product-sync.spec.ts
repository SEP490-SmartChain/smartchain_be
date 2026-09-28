import { diffProductSync } from './product-sync';
import type { ProductSyncItem, ProductSyncSnapshot } from './product.types';

const current: ProductSyncSnapshot = {
  id: '00000000-0000-4000-8000-000000000010',
  sku: 'SKU-001',
  name: 'Sample Product',
  weightG: 500,
  lengthCm: '10.50',
  widthCm: '5.25',
  heightCm: '3.00',
  declaredValue: '120000.00',
  isActive: true,
  isFragile: true,
  containsLiquid: false,
  containsBattery: false,
  isMagnetic: false,
  isDangerousGoods: true,
  dangerousGoodsCode: 'UN3481',
};

function incoming(overrides: Partial<ProductSyncItem> = {}): ProductSyncItem {
  return {
    sku: 'SKU-001',
    name: 'Sample Product',
    weightG: 500,
    lengthCm: 10.5,
    widthCm: 5.25,
    heightCm: 3,
    declaredValue: 120000,
    ...overrides,
  };
}

describe('diffProductSync', () => {
  it('returns null when the ERP sends the stored values in another numeric form', () => {
    expect(diffProductSync(current, incoming())).toBeNull();
  });

  it('returns only the required attributes whose value changed', () => {
    expect(
      diffProductSync(
        current,
        incoming({ weightG: 750, heightCm: 3.01, declaredValue: 99000 }),
      ),
    ).toEqual({ weightG: 750, heightCm: 3.01, declaredValue: 99000 });
  });

  it('keeps flags and status the ERP did not send even when they differ from defaults', () => {
    expect(diffProductSync(current, incoming({ name: 'Renamed' }))).toEqual({
      name: 'Renamed',
    });
  });

  it('applies optional attributes the ERP sent when they differ', () => {
    expect(
      diffProductSync(
        current,
        incoming({
          isActive: false,
          isFragile: true,
          containsBattery: true,
          dangerousGoodsCode: 'UN3480',
        }),
      ),
    ).toEqual({
      isActive: false,
      containsBattery: true,
      dangerousGoodsCode: 'UN3480',
    });
  });

  it('clears the dangerous goods code when the ERP sends null', () => {
    expect(
      diffProductSync(
        current,
        incoming({ isDangerousGoods: false, dangerousGoodsCode: null }),
      ),
    ).toEqual({ isDangerousGoods: false, dangerousGoodsCode: null });
  });
});
