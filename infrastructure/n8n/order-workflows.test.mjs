import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { mapOrderRow, sheetOrderResult } from './order-mapping.mjs';
import {
  mapSellerSheetRow,
  sellerSheetResult,
} from './seller-sheet-mapping.mjs';
import {
  createMockchannelServer,
  mockchannelConfig,
} from '../mockchannel/server.mjs';

const productId = '00000000-0000-4000-8000-000000000001';
const orderId = '00000000-0000-4000-8000-000000000002';
const order = {
  externalOrderCode: 'mock-1',
  sourceChannel: 'mockchannel',
  recipientName: 'Test',
  recipientPhone: '0900000000',
  recipientAddress: 'Test address',
  toProvinceCode: '01',
  toWardCode: '00001',
  codAmount: '100000',
  declaredValue: '100000',
  customerShippingFee: '0',
  shippingFeePayer: 'SENDER',
  items: [{ productId, qty: 1, unitPrice: '100000' }],
};
const row = {
  ...order,
  rowId: 'sheet-row-1',
  ready: 'YES',
  items: JSON.stringify(order.items),
};
test('readable storefront maps SKU and names without weakening scope or item validation', () => {
  const {
    toProvinceCode: ignoredProvince,
    toWardCode: ignoredWard,
    ...base
  } = order;
  void ignoredProvince;
  void ignoredWard;
  const human = {
    ...base,
    provinceName: 'Hà Nội',
    wardName: 'Ba Đình',
    items: [{ sku: 'AO-001', qty: 2, unitPrice: '50000' }],
  };
  const mapped = mapOrderRow({ rowId: 'mock.human', order: human }, true);
  assert.equal(mapped.valid, true);
  assert.equal(mapped.entry, true);
  assert.deepEqual(mapped.payload, human);
  assert.equal(
    mapOrderRow(
      { rowId: 'mock.human', order: { ...human, tenantId: productId } },
      true,
    ).valid,
    false,
  );
  assert.equal(
    mapOrderRow(
      {
        rowId: 'mock.human',
        order: { ...human, items: [human.items[0], human.items[0]] },
      },
      true,
    ).valid,
    false,
  );
});
test('seller sheet uses normal columns, exact amounts and only actual acceptance writeback', async () => {
  const sheet = {
    'Mã đơn': 'ORCA-SHEET-1',
    'Gửi đơn': 'Có',
    'Người nhận': 'Khách thử',
    'Số điện thoại': '0900000001',
    'Địa chỉ': '12 Đường thử',
    'Tỉnh/Thành phố': 'Hà Nội',
    'Phường/Xã': 'Ba Đình',
    'Sản phẩm': 'AO-001 — Áo thun',
    'Số lượng': 2,
    'Đơn giá (VND)': 100000,
    'Sản phẩm 2': 'AO-002 — Quần',
    'Số lượng 2': 1,
    'Đơn giá 2 (VND)': 50000,
  };
  const mapped = mapSellerSheetRow(sheet);
  assert.equal(mapped.valid, true);
  assert.equal(mapped.payload.declaredValue, '250000');
  assert.equal(mapped.payload.items.length, 2);
  // Sheets can omit blank cells entirely; current templates still auto-total.
  assert.equal(mapped.payload.codAmount, '250000');
  assert.equal(
    mapSellerSheetRow({ ...sheet, 'Tiền thu hộ (VND)': '' }).payload.codAmount,
    '0',
  );
  const current = mapSellerSheetRow({
    ...sheet,
    'Tiền hàng còn phải thu (VND)': '',
    'Phí ship còn phải thu khách (VND)': 30000,
    'Người trả phí': 'Khách trả phí giao hàng',
  });
  assert.equal(current.valid, true);
  assert.equal(current.payload.codAmount, '250000');
  assert.equal(current.payload.customerShippingFee, '30000');
  const prepaid = mapSellerSheetRow({
    ...sheet,
    'Tiền hàng còn phải thu (VND)': 0,
  });
  assert.equal(prepaid.payload.codAmount, '0');
  assert.equal(
    mapSellerSheetRow({
      ...sheet,
      'Phí ship còn phải thu khách (VND)': 30000,
      'Người trả phí': 'Shop miễn phí giao hàng',
    }).valid,
    false,
  );
  assert.equal(
    mapSellerSheetRow({ ...sheet, 'Số điện thoại': 900000001 }).valid,
    false,
  );
  assert.equal(mapSellerSheetRow({ ...sheet, 'Gửi đơn': 'Không' }), null);
  const badCode = mapSellerSheetRow({ ...sheet, 'Mã đơn': 'Mã tự chọn' });
  assert.equal(badCode.valid, false);
  assert.equal(badCode.writeback, true);
  assert.match(sellerSheetResult(badCode, null)['Thông báo'], /Giữ mã đơn/);
  assert.equal(
    mapSellerSheetRow({ ...sheet, 'Tham chiếu ORCA': orderId }),
    null,
  );
  assert.equal(
    sellerSheetResult(mapped, {
      body: { success: true, data: { orderId: 'fake', status: 'RECEIVED' } },
    })['Tham chiếu ORCA'],
    '',
  );
  assert.equal(
    sellerSheetResult(mapped, {
      body: { success: true, data: { orderId, status: 'RECEIVED' } },
    })['Tham chiếu ORCA'],
    orderId,
  );
  const wf = JSON.parse(
    await readFile(
      new URL('./workflows/orca-wf02-seller-sheet.json', import.meta.url),
      'utf8',
    ),
  );
  assert.equal(
    wf.nodes.find((n) => n.id === 'ingest').parameters.url,
    'https://api.orcaaxis.tech/api/v1/ingest/orders/entry',
  );
  assert.equal(
    wf.nodes.find((n) => n.id === 'trigger').type,
    'n8n-nodes-base.scheduleTrigger',
  );
  const readReady = wf.nodes.find((n) => n.id === 'read-ready');
  assert.equal(readReady.parameters.operation, 'read');
  assert.equal(readReady.parameters.filtersUI, undefined);
  assert.equal(readReady.parameters.options.returnFirstMatch, false);
  assert.equal(
    wf.nodes.find((n) => n.id === 'writeback').parameters.columns.value[
      'Gửi đơn'
    ],
    '={{ $json["Gửi đơn"] }}',
  );
  assert.deepEqual(
    wf.nodes.find((n) => n.id === 'writeback').parameters.columns
      .matchingColumns,
    ['row_number'],
  );
});
test('Sheets mapping preserves stable reference, leading zeroes and exact VND; skips non-ready/accepted rows', () => {
  assert.deepEqual(mapOrderRow(row), {
    valid: true,
    writeback: true,
    rowId: row.rowId,
    payload: order,
  });
  assert.equal(mapOrderRow({ ...row, ready: '' }), null);
  assert.equal(mapOrderRow({ ...row, orcaOrderId: orderId }), null);
  assert.equal(mapOrderRow({ ...row, recipientPhone: 900000000 }).valid, false);
  assert.equal(mapOrderRow({ ...row, codAmount: '1.5' }).valid, false);
  assert.equal(mapOrderRow({ ...row, items: 'not JSON' }).valid, false);
  assert.equal(mapOrderRow({ ...row, rowId: '' }).writeback, false);
});
test('storefront mapping rejects forged scope, duplicate SKU and incomplete drafts', () => {
  assert.deepEqual(
    mapOrderRow({ rowId: 'mock-1', order }, true).payload,
    order,
  );
  assert.equal(
    mapOrderRow(
      { rowId: 'mock-1', order: { ...order, tenantId: productId } },
      true,
    ).valid,
    false,
  );
  assert.equal(
    mapOrderRow(
      {
        rowId: 'mock-1',
        order: { ...order, items: [order.items[0], order.items[0]] },
      },
      true,
    ).valid,
    false,
  );
  assert.equal(
    mapOrderRow({ rowId: 'mock-1', order: { ...order, toWardCode: '' } }, true)
      .valid,
    false,
  );
});
test('writeback records only actual accepted references and marks failures for retry', () => {
  const mapped = mapOrderRow(row);
  assert.deepEqual(
    sheetOrderResult(mapped, {
      body: { success: true, data: { orderId, status: 'RECEIVED' } },
    }),
    {
      rowId: row.rowId,
      orcaOrderId: orderId,
      orcaStatus: 'RECEIVED',
      orcaError: '',
    },
  );
  assert.equal(
    sheetOrderResult(mapped, { statusCode: 500, body: { success: false } })
      .orcaStatus,
    'RETRY_REQUIRED',
  );
  assert.equal(
    sheetOrderResult(mapped, {
      body: { success: true, data: { orderId: 'fake', status: 'RECEIVED' } },
    }).orcaOrderId,
    '',
  );
  assert.equal(
    sheetOrderResult(mapOrderRow({ ...row, items: 'invalid' }), null)
      .orcaStatus,
    'REJECTED',
  );
});
test('exported workflow Code nodes run the tested mapper and contain no privileged connections', async () => {
  for (const file of [
    'orca-wf01-storefront.json',
    'orca-wf02-google-sheets.json',
  ]) {
    const workflow = JSON.parse(
      await readFile(new URL(`./workflows/${file}`, import.meta.url), 'utf8'),
    );
    assert.equal(workflow.active, false);
    assert.equal(workflow.settings.saveDataSuccessExecution, 'none');
    const code = workflow.nodes.find((node) => node.name.startsWith('Map '));
    const run = new Function('$input', code.parameters.jsCode);
    const input = file.includes('wf01')
      ? { body: { rowId: 'mock-1', order } }
      : row;
    assert.equal(run({ all: () => [{ json: input }] })[0].json.valid, true);
    assert.equal(
      workflow.nodes.some((node) => /postgres|redis|mongo/i.test(node.type)),
      false,
    );
    const ingest = workflow.nodes.find((node) => node.id === 'ingest');
    assert.equal(
      ingest.parameters.url,
      file.includes('wf01')
        ? "={{ $json.entry ? 'https://api.orcaaxis.tech/api/v1/ingest/orders/entry' : 'https://api.orcaaxis.tech/api/v1/ingest/orders' }}"
        : 'https://api.orcaaxis.tech/api/v1/ingest/orders',
    );
    assert.equal(
      ingest.parameters.headerParameters.parameters[0].value,
      '={{ $json.rowId }}',
    );
    assert.equal(
      ingest.parameters.options.redirect.redirect.followRedirects,
      false,
    );
  }
  const workflow = JSON.parse(
    await readFile(
      new URL('./workflows/orca-wf02-google-sheets.json', import.meta.url),
      'utf8',
    ),
  );
  const write = workflow.nodes.find((node) => node.id === 'writeback');
  assert.equal(write.parameters.operation, 'update');
  assert.deepEqual(write.parameters.columns.matchingColumns, ['rowId']);
});
test('mockchannel keeps credentials server-side, proxies the stable reference and handles upstream outage safely', async () => {
  let call;
  let outage = false;
  const config = mockchannelConfig({
    MOCKCHANNEL_N8N_WEBHOOK_URL: 'http://localhost:5678/webhook/fixture',
    MOCKCHANNEL_WEBHOOK_TOKEN: 'test-secret-not-for-browser',
    MOCKCHANNEL_PRODUCT_ID: productId,
  });
  const server = createMockchannelServer(config, async (...args) => {
    call = args;
    if (outage) throw new Error('Offline');
    return Response.json(
      { success: true, data: { orderId, status: 'RECEIVED' } },
      { status: 202 },
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal(
      JSON.stringify(await (await fetch(`${base}/config`)).json()).includes(
        config.token,
      ),
      false,
    );
    const send = (origin = base) =>
      fetch(`${base}/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Idempotency-Key': 'mock.stable',
          Origin: origin,
        },
        body: JSON.stringify(order),
      });
    assert.equal((await send()).status, 202);
    assert.equal(call[1].headers['X-Mockchannel-Token'], config.token);
    assert.equal(JSON.parse(call[1].body).rowId, 'mock.stable');
    assert.equal(call[1].redirect, 'error');
    assert.equal((await send('https://other.example.test')).status, 403);
    outage = true;
    const failed = await send();
    assert.equal(failed.status, 502);
    assert.deepEqual(await failed.json(), { code: 'RETRY_SAME_REFERENCE' });
    assert.throws(() =>
      mockchannelConfig({
        ...config,
        MOCKCHANNEL_N8N_WEBHOOK_URL: 'http://external.example.test',
        MOCKCHANNEL_WEBHOOK_TOKEN: config.token,
        MOCKCHANNEL_PRODUCT_ID: productId,
      }),
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('v2 seller sheet derives outstanding amounts and rejects missing version or overpayments', () => {
  const row = {
    _orca_payment_version: '2',
    'Mã đơn': 'PAYMENT-1',
    'Gửi đơn': 'Có',
    'Người nhận': 'Test',
    'Số điện thoại': '0900000001',
    'Địa chỉ': 'Test street',
    'Tỉnh/Thành phố': 'Hà Nội',
    'Phường/Xã': 'Ba Đình',
    'Sản phẩm': 'MUG — Mug',
    'Số lượng': 2,
    'Đơn giá (VND)': 200000,
    'Giảm giá đơn (VND)': 50000,
    'Tiền hàng khách đã trả (VND)': 100000,
    'Phí giao hàng thu khách (VND)': 30000,
    'Phí giao hàng khách đã trả (VND)': 10000,
    'Người trả phí': 'Khách trả phí giao hàng',
  };
  const mapped = mapSellerSheetRow(row);
  assert.equal(mapped.valid, true);
  assert.equal(mapped.payload.codAmount, '250000');
  assert.equal(mapped.payload.customerShippingFee, '20000');
  assert.equal(mapped.payload.paymentBreakdown.goodsPaidAmount, '100000');
  assert.equal(
    mapSellerSheetRow({ ...row, _orca_payment_version: '' }).valid,
    false,
  );
  assert.equal(
    mapSellerSheetRow({ ...row, 'Tiền hàng khách đã trả (VND)': 350001 }).valid,
    false,
  );
  assert.equal(
    mapSellerSheetRow({ ...row, 'Người trả phí': 'Shop miễn phí giao hàng' })
      .valid,
    false,
  );
});
test('storefront forwards every explicit payment field and rejects null/incomplete snapshots', () => {
  const paymentBreakdown = {
    discountAmount: '10000',
    goodsPaidAmount: '20000',
    shippingChargeAmount: '0',
    shippingPaidAmount: '0',
  };
  const mapped = mapOrderRow(
    {
      rowId: 'payment.1',
      order: { ...order, codAmount: '70000', paymentBreakdown },
    },
    true,
  );
  assert.equal(mapped.valid, true);
  assert.deepEqual(mapped.payload.paymentBreakdown, paymentBreakdown);
  for (const payment of [null, {}, { ...paymentBreakdown, extra: '0' }])
    assert.equal(
      mapOrderRow(
        { rowId: 'payment.1', order: { ...order, paymentBreakdown: payment } },
        true,
      ).valid,
      false,
    );
});
