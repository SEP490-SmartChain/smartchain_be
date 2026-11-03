import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  mapSellerSheetRows,
  sellerSheetResults,
} from './seller-sheet-mapping.mjs';

const orderId = '00000000-0000-4000-8000-000000000002';
test('writeback explains inactive service and replay without exposing raw errors', () => {
  const mapped = { valid: true, orderCode: 'SHOP-001', sheetRows: [2, 3] };
  const inactive = sellerSheetResults(mapped, {
    body: {
      success: false,
      error: {
        code: 'ORDERS.SELLER_NOT_ACTIVE',
        message: 'private upstream details',
      },
    },
  });
  assert.ok(
    inactive.every((row) => row['Trạng thái ORCA'] === 'Cần kích hoạt dịch vụ'),
  );
  assert.ok(inactive.every((row) => row['Thông báo'].includes('hợp đồng')));
  assert.ok(
    inactive.every(
      (row) => row['Gửi đơn'] === 'Không' && !row['Tham chiếu ORCA'],
    ),
  );
  const unknown = sellerSheetResults(mapped, {
    body: {
      success: false,
      error: { code: 'UNKNOWN', message: 'private upstream details' },
    },
  });
  assert.ok(unknown.every((row) => !row['Thông báo'].includes('private')));
  const replay = sellerSheetResults(mapped, {
    body: {
      success: true,
      data: { status: 'RECEIVED', orderId, replayed: true },
    },
  });
  assert.ok(
    replay.every(
      (row) =>
        row['Trạng thái ORCA'] === 'Đơn đã tồn tại' &&
        row['Tham chiếu ORCA'] === orderId,
    ),
  );
});
const head = (extra = {}) => ({
  row_number: 2,
  'Mã đơn': 'SHOP-001',
  'Gửi đơn': 'Có',
  'Người nhận': 'Người nhận kiểm thử',
  'Số điện thoại': '0900000001',
  'Địa chỉ': '12 Đường kiểm thử',
  'Tỉnh/Thành phố': 'Hà Nội',
  'Phường/Xã': 'Ngọc Hà',
  'Sản phẩm': 'MUG — Cốc',
  'Số lượng': 2,
  'Đơn giá (VND)': 89000,
  'Giảm giá đơn (VND)': 30000,
  'Tiền hàng khách đã trả (VND)': 100000,
  'Phí giao hàng thu khách (VND)': 30000,
  'Phí giao hàng khách đã trả (VND)': 0,
  'Người trả phí': 'Khách trả phí giao hàng',
  _orca_payment_version: '2',
  _orca_sheet_version: '3',
  ...extra,
});
const line = (extra = {}) => ({
  row_number: 3,
  'Mã đơn': 'SHOP-001',
  'Gửi đơn': 'Không',
  'Sản phẩm': 'CAP — Mũ',
  'Số lượng': 1,
  'Đơn giá (VND)': 129000,
  _orca_payment_version: '2',
  _orca_sheet_version: '3',
  ...extra,
});

test('groups four product lines into one order and applies payment once', () => {
  const [order] = mapSellerSheetRows([
    head(),
    line(),
    line({ row_number: 4, 'Sản phẩm': 'TEE — Áo', 'Đơn giá (VND)': 159000 }),
    line({ row_number: 5, 'Sản phẩm': 'BAG — Túi', 'Đơn giá (VND)': 49000 }),
  ]);
  assert.equal(order.valid, true);
  assert.equal(order.rowId, 'sheet.SHOP-001');
  assert.equal(order.payload.items.length, 4);
  assert.equal(order.payload.declaredValue, '515000');
  assert.equal(order.payload.codAmount, '385000');
  assert.equal(order.payload.customerShippingFee, '30000');
  assert.equal(order.payload.paymentBreakdown.goodsPaidAmount, '100000');
  assert.deepEqual(order.sheetRows, [2, 3, 4, 5]);
});

test('keeps interleaved order groups separate and ignores unready groups', () => {
  const orders = mapSellerSheetRows([
    head(),
    head({ row_number: 3, 'Mã đơn': 'SHOP-002' }),
    line({ row_number: 4 }),
    head({ row_number: 5, 'Mã đơn': 'SHOP-003', 'Gửi đơn': 'Không' }),
  ]);
  assert.deepEqual(
    orders.map((o) => o.orderCode),
    ['SHOP-001', 'SHOP-002'],
  );
  assert.deepEqual(
    orders.map((o) => o.sheetRows),
    [[2, 4], [3]],
  );
  assert.deepEqual(
    orders.map((o) => o.inputIndex),
    [0, 1],
  );
});

test('rejects the whole group when any line is invalid or duplicated', () => {
  for (const bad of [
    line({ 'Số lượng': 0 }),
    line({ 'Đơn giá (VND)': '1.5' }),
    line({ 'Sản phẩm': 'MUG — Cốc' }),
    line({ 'Sản phẩm': '' }),
  ]) {
    const orders = mapSellerSheetRows([head(), bad]);
    assert.equal(orders.length, 1);
    assert.equal(orders[0].valid, false);
    assert.deepEqual(
      sellerSheetResults(orders[0], null).map((row) => row['Gửi đơn']),
      ['Không', 'Không'],
    );
  }
});

test('rejects conflicting order amounts without adding repeated amounts', () => {
  const [zero] = mapSellerSheetRows([
    head({ 'Giảm giá đơn (VND)': '' }),
    line({ 'Giảm giá đơn (VND)': 0 }),
  ]);
  assert.equal(zero.valid, true);
  assert.equal(zero.payload.paymentBreakdown.discountAmount, '0');
  const [same] = mapSellerSheetRows([
    head(),
    line({ 'Tiền hàng khách đã trả (VND)': 100000 }),
  ]);
  assert.equal(same.valid, true);
  assert.equal(same.payload.paymentBreakdown.goodsPaidAmount, '100000');
  for (const field of [
    'Tiền hàng khách đã trả (VND)',
    'Giảm giá đơn (VND)',
    'Người nhận',
  ]) {
    const [conflict] = mapSellerSheetRows([head(), line({ [field]: 'khác' })]);
    assert.equal(conflict.valid, false);
    assert.equal(conflict.code, 'CONFLICTING_ORDER_FIELDS');
    assert.ok(
      sellerSheetResults(conflict, null)[1]['Thông báo'].includes(field),
    );
  }
});

test('requires confirmation on the first line and skips a group already accepted', () => {
  const [wrong] = mapSellerSheetRows([
    head({ 'Gửi đơn': 'Không' }),
    line({ 'Gửi đơn': 'Có' }),
  ]);
  assert.equal(wrong.code, 'READY_ON_CONTINUATION');
  assert.deepEqual(
    mapSellerSheetRows([head({ 'Tham chiếu ORCA': orderId }), line()]),
    [],
  );
});

test('writes the actual reference to every line and does not invent one on timeout', () => {
  const [order] = mapSellerSheetRows([head(), line()]);
  const results = sellerSheetResults(order, {
    body: { success: true, data: { status: 'RECEIVED', orderId } },
  });
  assert.deepEqual(
    results.map((row) => row.row_number),
    [2, 3],
  );
  assert.deepEqual(
    results.map((row) => row['Tham chiếu ORCA']),
    [orderId, orderId],
  );
  assert.deepEqual(
    results.map((row) => row['Gửi đơn']),
    ['Có', 'Không'],
  );
  const failed = sellerSheetResults(order, { statusCode: 504 });
  assert.deepEqual(
    failed.map((row) => row['Tham chiếu ORCA']),
    ['', ''],
  );
  assert.deepEqual(
    failed.map((row) => row['Gửi đơn']),
    ['Không', 'Không'],
  );
});

test('keeps retry payload stable when continuation lines are reordered', () => {
  const a = line();
  const b = line({ row_number: 4, 'Sản phẩm': 'TEE — Áo' });
  const [first] = mapSellerSheetRows([head(), a, b]);
  const [again] = mapSellerSheetRows([
    head(),
    { ...b, row_number: 3 },
    { ...a, row_number: 4 },
  ]);
  assert.deepEqual(again.payload, first.payload);
  assert.equal(again.rowId, first.rowId);
});

test('enforces 100 lines, schema consistency and safe writeback identity', () => {
  const [tooMany] = mapSellerSheetRows([
    head(),
    ...Array.from({ length: 100 }, (_, i) =>
      line({ row_number: i + 3, 'Sản phẩm': `SKU-${i}` }),
    ),
  ]);
  assert.equal(tooMany.code, 'TOO_MANY_ITEMS');
  assert.equal(
    mapSellerSheetRows([head(), line({ _orca_sheet_version: '2' })])[0].code,
    'MIXED_SHEET_VERSIONS',
  );
  assert.equal(
    mapSellerSheetRows([head({ row_number: undefined })])[0].writeback,
    false,
  );
  const [missingCode] = mapSellerSheetRows([head({ 'Mã đơn': '' })]);
  assert.equal(missingCode.valid, false);
  assert.equal(missingCode.writeback, true);
});

test('runs exported grouping and result nodes with paired items from multiple orders', async () => {
  const wf = JSON.parse(
    await readFile(
      new URL('./workflows/orca-wf02-seller-sheet.json', import.meta.url),
      'utf8',
    ),
  );
  const runMap = new Function(
    '$input',
    wf.nodes.find((n) => n.id === 'map').parameters.jsCode,
  );
  const inputs = [
    head(),
    head({ row_number: 3, 'Mã đơn': 'SHOP-002' }),
    line({ row_number: 4 }),
  ];
  const groups = runMap({ all: () => inputs.map((json) => ({ json })) });
  assert.equal(groups.length, 2);
  assert.equal(groups[0].json.payload.items.length, 2);
  assert.deepEqual(groups[1].pairedItem, { item: 1 });
  const runResult = new Function(
    '$input',
    '$',
    wf.nodes.find((n) => n.id === 'result').parameters.jsCode,
  );
  const secondId = '00000000-0000-4000-8000-000000000003';
  const results = runResult(
    {
      all: () =>
        [orderId, secondId].map((id) => ({
          json: {
            body: { success: true, data: { status: 'RECEIVED', orderId: id } },
          },
        })),
    },
    () => ({ itemMatching: (i) => groups[i] }),
  );
  assert.deepEqual(
    results.map((r) => [
      r.json.row_number,
      r.json['Tham chiếu ORCA'],
      r.pairedItem.item,
    ]),
    [
      [2, orderId, 0],
      [4, orderId, 0],
      [3, secondId, 1],
    ],
  );
});
