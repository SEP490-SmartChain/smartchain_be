const form = document.querySelector('#order-form');
const result = document.querySelector('#result');
const fields = document.querySelector('#fields');
const newOrder = document.querySelector('#new-order');
let product;
let operation;
let pending = false;
let automaticCode = `ORCA-${crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
const province = form.elements.provinceName;
const ward = form.elements.wardName;
const sku = form.elements.sku;
function paymentAmounts() {
  const goods =
    BigInt(Number(form.elements.qty.value)) *
    BigInt(form.elements.unitPrice.value);
  const discountAmount = form.elements.discountAmount.value || '0';
  const net = goods - BigInt(discountAmount);
  const goodsPaidAmount =
    form.elements.paymentMode.value === 'PAID'
      ? net.toString()
      : form.elements.paymentMode.value === 'PARTIAL'
        ? form.elements.goodsPaidAmount.value
        : '0';
  const shippingChargeAmount =
    form.elements.shippingFeePayer.value === 'RECIPIENT'
      ? form.elements.shippingChargeAmount.value
      : '0';
  const shippingPaidAmount =
    form.elements.shippingFeePayer.value === 'RECIPIENT'
      ? form.elements.shippingPaidAmount.value
      : '0';
  const cod = net - BigInt(goodsPaidAmount);
  const fee = BigInt(shippingChargeAmount) - BigInt(shippingPaidAmount);
  if (net < 0n || cod < 0n || fee < 0n || cod + fee > 999999999999n)
    throw new Error('Invalid payment');
  return {
    goods,
    cod,
    fee,
    paymentBreakdown: {
      discountAmount,
      goodsPaidAmount,
      shippingChargeAmount,
      shippingPaidAmount,
    },
  };
}
function updatePayment() {
  document.querySelector('#cod-field').hidden =
    form.elements.paymentMode.value !== 'PARTIAL';
  form.elements.goodsPaidAmount.required =
    form.elements.paymentMode.value === 'PARTIAL';
  document.querySelector('#shipping-paid-field').hidden =
    form.elements.shippingFeePayer.value !== 'RECIPIENT';
  document.querySelector('#fee-field').hidden =
    form.elements.shippingFeePayer.value !== 'RECIPIENT';
  try {
    const { cod, fee } = paymentAmounts();
    document.querySelector('#collection-total').textContent =
      `Tổng người nhận phải trả khi giao: ${(cod + fee).toLocaleString('vi-VN')} ₫`;
  } catch {
    document.querySelector('#collection-total').textContent =
      'Nhập số lượng và giá hợp lệ để tính tiền.';
  }
}
form.addEventListener('input', updatePayment);
form.elements.paymentMode.addEventListener('change', () => {
  if (form.elements.paymentMode.value === 'PARTIAL') {
    try {
      form.elements.goodsPaidAmount.value = '0';
    } catch {
      form.elements.goodsPaidAmount.value = '0';
    }
  }
  updatePayment();
});
updatePayment();
fetch('/config')
  .then((response) => response.json())
  .then((config) => {
    product = config;
    document.querySelector('#product-name').textContent =
      'Chọn sản phẩm và địa chỉ giao hàng';
    if (!config.products?.length || !config.locations?.length) {
      fields.disabled = true;
      result.textContent =
        'Danh mục chưa được cấu hình. Người quản trị cần kết nối danh mục sản phẩm và địa chỉ ORCA trước khi đặt đơn.';
      return;
    }
    config.products.forEach((item) =>
      sku.add(new Option(`${item.sku} · ${item.name}`, item.sku)),
    );
    config.locations
      .filter((item) => item.type === 'PROVINCE')
      .forEach((item) => province.add(new Option(item.name, item.name)));
  })
  .catch(() => {
    result.textContent = 'Không tải được cấu hình SKU.';
  });
province.addEventListener('change', () => {
  ward.replaceChildren(new Option('Chọn phường/xã', ''));
  const selected = product.locations.find(
    (item) => item.type === 'PROVINCE' && item.name === province.value,
  );
  product.locations
    .filter(
      (item) => item.type === 'WARD' && item.parentCode === selected?.code,
    )
    .forEach((item) => ward.add(new Option(item.name, item.name)));
  ward.disabled = !selected;
});
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (pending || !product) return;
  const values = Object.fromEntries(new FormData(form));
  const {
    qty,
    unitPrice,
    sku: selectedSku,
    paymentMode: _paymentMode,
    discountAmount: _discount,
    goodsPaidAmount: _paid,
    shippingChargeAmount: _shipping,
    shippingPaidAmount: _shippingPaid,
    ...recipient
  } = values;
  let amounts;
  try {
    amounts = paymentAmounts();
  } catch {
    result.textContent =
      'Kiểm tra giảm giá và các khoản đã trả: không được vượt tiền hàng hoặc phí ship.';
    return;
  }
  const order = {
    ...recipient,
    paymentBreakdown: amounts.paymentBreakdown,
    codAmount: amounts.cod.toString(),
    customerShippingFee: amounts.fee.toString(),
    externalOrderCode: recipient.externalOrderCode.trim() || automaticCode,
    declaredValue:
      recipient.declaredValue.trim() ||
      String(BigInt(Number(qty)) * BigInt(unitPrice)),
    sourceChannel: 'mockchannel',
    items: [{ sku: selectedSku, qty: Number(qty), unitPrice }],
  };
  const payload = JSON.stringify(order);
  if (!operation || operation.payload !== payload)
    operation = { payload, key: `mock.${crypto.randomUUID()}` };
  pending = true;
  fields.disabled = true;
  result.textContent = 'Đang gửi đơn…';
  try {
    const response = await fetch('/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Idempotency-Key': operation.key,
      },
      body: payload,
      signal: AbortSignal.timeout(30000),
    });
    const body = await response.json();
    if (response.status !== 202 || !body.success)
      throw new Error('not accepted');
    result.textContent = `Đã tiếp nhận đơn ${order.externalOrderCode}. Xem trạng thái xử lý trong ORCA.`;
    newOrder.hidden = false;
  } catch {
    result.textContent =
      'Chưa xác nhận được kết quả. Thử lại cùng bản nháp để giữ mã tham chiếu.';
    fields.disabled = false;
  } finally {
    pending = false;
  }
});
newOrder.addEventListener('click', () => {
  form.reset();
  updatePayment();
  ward.disabled = true;
  fields.disabled = false;
  operation = undefined;
  automaticCode = `ORCA-${crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
  result.textContent = '';
  newOrder.hidden = true;
});

// SS-1273 / SS-1317: read-only view of what WF-07/WF-08 applied to this channel.
const shipmentRows = document.querySelector('#shipment-status');
const stockRows = document.querySelector('#channel-stock');
function fillRows(body, rows) {
  body.replaceChildren(
    ...rows.map((cells) => {
      const tr = document.createElement('tr');
      for (const value of cells) {
        const td = document.createElement('td');
        td.textContent = String(value);
        tr.append(td);
      }
      return tr;
    }),
  );
}
async function refreshChannelState() {
  try {
    const response = await fetch('/channel/state');
    if (!response.ok) return;
    const state = await response.json();
    fillRows(
      shipmentRows,
      state.shipments.map((item) => [
        item.orderId.slice(0, 8),
        item.carrierCode,
        item.status,
        new Date(item.eventTime).toLocaleString('vi-VN'),
      ]),
    );
    fillRows(
      stockRows,
      state.stock.map((item) => [item.sku, item.availableQty, item.version]),
    );
  } catch {
    // The storefront keeps showing the last known state while the server restarts.
  }
}
void refreshChannelState();
setInterval(() => void refreshChannelState(), 5000);
