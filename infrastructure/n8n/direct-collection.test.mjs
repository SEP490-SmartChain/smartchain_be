import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapSellerSheetRows } from './seller-sheet-mapping.mjs';

const first = () => ({
  row_number: 2,
  _orca_sheet_version: '4',
  'Mã đơn': 'DIRECT-1',
  'Người nhận': 'Test',
  'Số điện thoại': '0900000000',
  'Địa chỉ': 'Test address',
  'Tỉnh/Thành phố': 'Hà Nội',
  'Phường/Xã': 'Ba Đình',
  'Sản phẩm': 'SKU-A — Product',
  'Số lượng': 2,
  'Tổng thu hộ (VND)': '220000',
  'Gửi đơn': 'Có',
});
test('maps total collection once without sale prices, buyer shipping or technical credentials', () => {
  const mapped = mapSellerSheetRows([
    first(),
    {
      row_number: 3,
      _orca_sheet_version: '4',
      'Mã đơn': 'DIRECT-1',
      'Sản phẩm': 'SKU-B',
      'Số lượng': 1,
    },
  ]);
  assert.equal(mapped.length, 1);
  assert.equal(mapped[0].valid, true);
  assert.equal(mapped[0].payload.collectionAmount, '220000');
  assert.deepEqual(mapped[0].payload.items, [
    { sku: 'SKU-A', qty: 2 },
    { sku: 'SKU-B', qty: 1 },
  ]);
  assert.equal('codAmount' in mapped[0].payload, false);
  assert.equal('customerShippingFee' in mapped[0].payload, false);
});
test('requires explicit collection and accepts zero; rejects conflicting groups and mixed versions', () => {
  for (const value of ['', undefined, '-1', '1.5']) {
    assert.equal(
      mapSellerSheetRows([{ ...first(), 'Tổng thu hộ (VND)': value }])[0].valid,
      false,
    );
  }
  assert.equal(
    mapSellerSheetRows([{ ...first(), 'Tổng thu hộ (VND)': '0' }])[0].valid,
    true,
  );
  assert.equal(
    mapSellerSheetRows([
      first(),
      { ...first(), row_number: 3, 'Tổng thu hộ (VND)': '230000' },
    ])[0].valid,
    false,
  );
  assert.equal(
    mapSellerSheetRows([
      first(),
      { ...first(), row_number: 3, _orca_sheet_version: '3' },
    ])[0].valid,
    false,
  );
});

test('omits whitespace-only delivery notes instead of sending an invalid empty note', () => {
  const mapped = mapSellerSheetRows([
    { ...first(), 'Ghi chú giao hàng': '   ' },
  ]);
  assert.equal(mapped[0].valid, true);
  assert.equal('deliveryNote' in mapped[0].payload, false);
});
