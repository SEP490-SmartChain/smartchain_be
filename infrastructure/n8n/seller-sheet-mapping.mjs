// Seller cells are plain values. JSON is assembled by the connector, never by the seller.
export function mapSellerSheetRow(row) {
  if (row['Gửi đơn'] !== 'Có' || row['Tham chiếu ORCA']) return null;
  const code = String(row['Mã đơn'] ?? '').trim();
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(code))
    return {
      valid: false,
      writeback: !!code,
      orderCode: code,
      code: 'INVALID_ORDER_CODE',
    };
  const items = [];
  let valid = true;
  for (const suffix of ['', ' 2', ' 3']) {
    const selected = row[`Sản phẩm${suffix}`];
    if (!selected && suffix) continue;
    const qty = Number(row[`Số lượng${suffix}`]);
    const unitPrice = String(row[`Đơn giá${suffix} (VND)`] ?? '').trim();
    const sku = String(selected ?? '')
      .split(' — ')[0]
      .trim();
    if (
      !sku ||
      sku.length > 100 ||
      !Number.isInteger(qty) ||
      qty < 1 ||
      qty > 1000000 ||
      !/^(0|[1-9]\d{0,11})$/.test(unitPrice)
    )
      valid = false;
    items.push({ sku, qty, unitPrice });
  }
  const phone = row['Số điện thoại'];
  if (
    ![
      '',
      'Người gửi',
      'Người nhận',
      'Shop miễn phí giao hàng',
      'Khách trả phí giao hàng',
    ].includes(String(row['Người trả phí'] ?? ''))
  )
    valid = false;
  if (new Set(items.map((item) => item.sku)).size !== items.length)
    valid = false;
  if (typeof phone !== 'string' || !/^0\d{9}$/.test(phone)) valid = false;
  const total = valid
    ? items
        .reduce(
          (sum, item) => sum + BigInt(item.qty) * BigInt(item.unitPrice),
          0n,
        )
        .toString()
    : '0';
  const payload = {
    externalOrderCode: code,
    sourceChannel: 'Google Sheets',
    recipientName: String(row['Người nhận'] ?? '').trim(),
    recipientPhone: phone,
    recipientAddress: String(row['Địa chỉ'] ?? '').trim(),
    provinceName: String(row['Tỉnh/Thành phố'] ?? '').trim(),
    wardName: String(row['Phường/Xã'] ?? '').trim(),
    codAmount: String(
      Object.hasOwn(row, 'Tiền hàng còn phải thu (VND)') ||
        !Object.hasOwn(row, 'Tiền thu hộ (VND)')
        ? row['Tiền hàng còn phải thu (VND)'] === '' ||
          row['Tiền hàng còn phải thu (VND)'] == null
          ? total
          : row['Tiền hàng còn phải thu (VND)']
        : row['Tiền thu hộ (VND)'] || '0',
    ),
    declaredValue: total,
    customerShippingFee:
      String(
        row['Phí ship còn phải thu khách (VND)'] ??
          row['Phí giao hàng (VND)'] ??
          '0',
      ) || '0',
    shippingFeePayer: ['Người nhận', 'Khách trả phí giao hàng'].includes(
      row['Người trả phí'],
    )
      ? 'RECIPIENT'
      : 'SENDER',
    items,
  };
  if (String(row['_orca_payment_version'] ?? '') === '2') {
    const names = [
      'Giảm giá đơn (VND)',
      'Tiền hàng khách đã trả (VND)',
      'Phí giao hàng thu khách (VND)',
      'Phí giao hàng khách đã trả (VND)',
    ];
    const values = names.map((name) => String(row[name] ?? '').trim() || '0');
    if (values.some((v) => !/^(0|[1-9]\d{0,11})$/.test(v))) valid = false;
    if (valid) {
      const [discount, paid, charge, shipPaid] = values.map(BigInt);
      if (
        discount + paid > BigInt(total) ||
        shipPaid > charge ||
        (payload.shippingFeePayer === 'SENDER' &&
          (charge !== 0n || shipPaid !== 0n))
      )
        valid = false;
      else {
        payload.paymentBreakdown = {
          discountAmount: values[0],
          goodsPaidAmount: values[1],
          shippingChargeAmount: values[2],
          shippingPaidAmount: values[3],
        };
        payload.codAmount = (BigInt(total) - discount - paid).toString();
        payload.customerShippingFee = (charge - shipPaid).toString();
      }
    }
  } else if (
    Object.hasOwn(row, '_orca_payment_version') ||
    [
      'Giảm giá đơn (VND)',
      'Tiền hàng khách đã trả (VND)',
      'Phí giao hàng khách đã trả (VND)',
    ].some((name) => Object.hasOwn(row, name))
  )
    valid = false;
  if (
    !payload.recipientName ||
    !payload.recipientAddress ||
    !payload.provinceName ||
    !payload.wardName ||
    ['codAmount', 'declaredValue', 'customerShippingFee'].some(
      (key) => !/^(0|[1-9]\d{0,11})$/.test(payload[key]),
    )
  )
    valid = false;
  if (
    valid &&
    ((payload.shippingFeePayer === 'SENDER' &&
      payload.customerShippingFee !== '0') ||
      BigInt(payload.codAmount) +
        (payload.shippingFeePayer === 'RECIPIENT'
          ? BigInt(payload.customerShippingFee)
          : 0n) >
        999999999999n)
  )
    valid = false;
  return {
    valid,
    writeback: true,
    rowId: `sheet.${code}`,
    orderCode: code,
    payload,
    ...(!valid ? { code: 'INVALID_SELLER_CELLS' } : {}),
  };
}
export function sellerSheetResult(mapped, response) {
  const body = response?.body ?? response;
  const accepted =
    body?.success === true &&
    body?.data?.status === 'RECEIVED' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      body.data?.orderId ?? '',
    );
  return {
    'Mã đơn': mapped.orderCode,
    'Tham chiếu ORCA': accepted ? body.data.orderId : '',
    'Trạng thái ORCA': accepted
      ? 'Đã tiếp nhận'
      : mapped.valid
        ? 'Chưa xác nhận'
        : 'Cần sửa dữ liệu',
    'Thông báo': accepted
      ? 'ORCA đang xử lý đơn.'
      : mapped.valid
        ? 'Chưa nhận được xác nhận. Kiểm tra đơn và thử lại bằng cách chuyển Gửi đơn sang Không rồi Có. Giữ nguyên mã đơn.'
        : mapped.code === 'INVALID_ORDER_CODE'
          ? 'Giữ mã đơn đã tạo sẵn trong mẫu. Mã riêng tối đa 100 ký tự, dùng chữ không dấu, số và dấu chấm/gạch dưới/gạch ngang. Sửa mã rồi chuyển Gửi đơn sang Không rồi Có.'
          : 'Kiểm tra người nhận, số điện thoại, địa chỉ, sản phẩm, số lượng và giá. Sửa dữ liệu rồi chuyển Gửi đơn sang Không rồi Có.',
  };
}
