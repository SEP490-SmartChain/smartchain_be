// Seller cells are plain values. JSON is assembled by the connector, never by the seller.
export function mapSellerSheetRow(row, groupedItems) {
  if (row['Gửi đơn'] !== 'Có' || row['Tham chiếu ORCA']) return null;
  const code = String(row['Mã đơn'] ?? '').trim();
  if (String(row._orca_sheet_version ?? '') === '4') {
    const money = (value) =>
      typeof value === 'string' ||
      (typeof value === 'number' && Number.isSafeInteger(value))
        ? String(value).trim()
        : '';
    const collectionAmount = money(row['Tổng thu hộ (VND)']);
    const declaredValue = money(row['Giá trị khai báo (VND)']);
    const deliveryNote = String(row['Ghi chú giao hàng'] ?? '').trim();
    const items = (
      groupedItems ?? [
        {
          sku: String(row['Sản phẩm'] ?? '')
            .split(' — ')[0]
            .trim(),
          qty: Number(row['Số lượng']),
        },
      ]
    ).map(({ sku, qty }) => ({ sku, qty }));
    const valid =
      /^[A-Za-z0-9._-]{1,100}$/.test(code) &&
      /^(0|[1-9]\d{0,11})$/.test(collectionAmount) &&
      (!declaredValue || /^(0|[1-9]\d{0,11})$/.test(declaredValue)) &&
      typeof row['Số điện thoại'] === 'string' &&
      /^0\d{9}$/.test(row['Số điện thoại']) &&
      ['Người nhận', 'Địa chỉ', 'Tỉnh/Thành phố', 'Phường/Xã'].every((name) =>
        String(row[name] ?? '').trim(),
      ) &&
      items.length > 0 &&
      items.length <= 100 &&
      new Set(items.map((item) => item.sku)).size === items.length &&
      items.every(
        (item) =>
          item.sku &&
          item.sku.length <= 100 &&
          Number.isInteger(item.qty) &&
          item.qty > 0 &&
          item.qty <= 1000000,
      );
    return {
      valid,
      writeback: !!code,
      rowId: `sheet.${code}`,
      orderCode: code,
      ...(!valid
        ? {
            code: 'INVALID_SELLER_CELLS',
            message:
              'Kiểm tra người nhận, sản phẩm và tổng thu hộ. Nhập 0 nếu không thu tiền; không để trống.',
          }
        : {}),
      payload: {
        externalOrderCode: code,
        sourceChannel: 'Google Sheets',
        recipientName: String(row['Người nhận'] ?? '').trim(),
        recipientPhone: row['Số điện thoại'],
        recipientAddress: String(row['Địa chỉ'] ?? '').trim(),
        provinceName: String(row['Tỉnh/Thành phố'] ?? '').trim(),
        wardName: String(row['Phường/Xã'] ?? '').trim(),
        collectionAmount,
        ...(declaredValue ? { declaredValue } : {}),
        ...(deliveryNote ? { deliveryNote } : {}),
        items,
      },
    };
  }
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(code))
    return {
      valid: false,
      writeback: !!code,
      orderCode: code,
      code: 'INVALID_ORDER_CODE',
    };
  const items = groupedItems ?? [];
  let valid = true;
  for (const suffix of groupedItems ? [] : ['', ' 2', ' 3']) {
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
  if (items.length < 1 || items.length > 100) valid = false;
  for (const item of items) {
    if (
      !item.sku ||
      item.sku.length > 100 ||
      !Number.isInteger(item.qty) ||
      item.qty < 1 ||
      item.qty > 1000000 ||
      !/^(0|[1-9]\d{0,11})$/.test(item.unitPrice)
    )
      valid = false;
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

// Read all rows before grouping: filtering ready rows would silently omit continuation items.
export function mapSellerSheetRows(rows) {
  const groups = new Map();
  rows.forEach((row, index) => {
    const code = String(row['Mã đơn'] ?? '').trim();
    const key = code || `missing-code.${index}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ row, index });
  });
  const mapped = [];
  for (const lines of groups.values()) {
    lines.sort((a, b) => Number(a.row.row_number) - Number(b.row.row_number));
    const first = lines[0];
    if (lines.some(({ row }) => row['Tham chiếu ORCA'])) continue;
    if (!lines.some(({ row }) => row['Gửi đơn'] === 'Có')) continue;
    const sheetRows = lines.map(({ row }) => Number(row.row_number));
    const context = { sheetRows, inputIndex: first.index };
    const reject = (code, message) => ({
      ...context,
      valid: false,
      writeback: sheetRows.every((n) => Number.isInteger(n) && n >= 2),
      orderCode: String(first.row['Mã đơn'] ?? '').trim(),
      code,
      message,
    });
    if (sheetRows.some((n) => !Number.isInteger(n) || n < 2)) {
      mapped.push(
        reject(
          'MISSING_SHEET_ROW',
          'Không xác định được dòng trong bảng. Kiểm tra node đọc Google Sheets.',
        ),
      );
      continue;
    }
    const version = String(first.row._orca_sheet_version ?? '');
    const isGrouped = ['3', '4'].includes(version);
    if (!isGrouped) {
      if (lines.length !== 1)
        mapped.push(
          reject(
            'LEGACY_DUPLICATE_CODE',
            'Mẫu cũ chỉ hỗ trợ một dòng mỗi mã đơn. Chuyển sang mẫu mỗi dòng một sản phẩm.',
          ),
        );
      else mapped.push({ ...mapSellerSheetRow(first.row), ...context });
      continue;
    }
    if (first.row['Gửi đơn'] !== 'Có') {
      mapped.push(
        reject(
          'READY_ON_CONTINUATION',
          'Chỉ chọn Gửi đơn = Có ở dòng đầu của đơn, sau khi đã điền tất cả sản phẩm.',
        ),
      );
      continue;
    }
    if (lines.length > 100) {
      mapped.push(
        reject('TOO_MANY_ITEMS', 'Mỗi đơn tối đa 100 dòng sản phẩm.'),
      );
      continue;
    }
    if (
      lines.some(
        ({ row }) =>
          String(row._orca_sheet_version ?? '') !== version ||
          row['Sản phẩm 2'] ||
          row['Sản phẩm 3'],
      )
    ) {
      mapped.push(
        reject(
          'MIXED_SHEET_VERSIONS',
          'Các dòng cùng đơn phải dùng mẫu mới: một dòng một sản phẩm.',
        ),
      );
      continue;
    }
    const shared = [
      'Tổng thu hộ (VND)',
      'Giá trị khai báo (VND)',
      'Ghi chú giao hàng',
      'Người nhận',
      'Số điện thoại',
      'Địa chỉ',
      'Tỉnh/Thành phố',
      'Phường/Xã',
      'Người trả phí',
      'Giảm giá đơn (VND)',
      'Tiền hàng khách đã trả (VND)',
      'Phí giao hàng thu khách (VND)',
      'Phí giao hàng khách đã trả (VND)',
      '_orca_payment_version',
    ];
    const conflict = lines
      .slice(1)
      .flatMap(({ row }) =>
        shared.filter(
          (field) =>
            row[field] !== '' &&
            row[field] != null &&
            (field.endsWith('(VND)')
              ? (String(row[field]).trim() || '0') !==
                (String(first.row[field] ?? '').trim() || '0')
              : String(row[field]).trim() !==
                String(first.row[field] ?? '').trim()),
        ),
      )[0];
    if (conflict) {
      mapped.push(
        reject(
          'CONFLICTING_ORDER_FIELDS',
          `Thông tin ${conflict} khác nhau trong cùng đơn. Chỉ điền thông tin đơn và thanh toán ở dòng đầu; các dòng sau để trống.`,
        ),
      );
      continue;
    }
    const items = lines
      .map(({ row }) => ({
        sku: String(row['Sản phẩm'] ?? '')
          .split(' — ')[0]
          .trim(),
        qty: Number(row['Số lượng']),
        unitPrice: String(row['Đơn giá (VND)'] ?? '').trim(),
      }))
      .sort((a, b) => (a.sku < b.sku ? -1 : a.sku > b.sku ? 1 : 0));
    const order = mapSellerSheetRow(first.row, items);
    mapped.push({ ...order, ...context, writeback: true });
  }
  return mapped;
}

export function sellerSheetResults(mapped, response) {
  const result = sellerSheetResult(mapped, response);
  return mapped.sheetRows.map((row, index) => ({
    ...result,
    row_number: row,
    'Gửi đơn': result['Tham chiếu ORCA'] && index === 0 ? 'Có' : 'Không',
  }));
}
export function sellerSheetResult(mapped, response) {
  const body = response?.body ?? response;
  // Show only reviewed messages; upstream error text may contain internal information.
  const knownErrors = {
    'ORDERS.INVALID_DECLARED_VALUE': [
      'Cần cập nhật khai giá sản phẩm',
      'SKU cần có giá trị khai báo nguyên VND lớn hơn 0 trong danh mục. Cập nhật sản phẩm rồi gửi lại với cùng mã đơn.',
    ],
    'AUTH.FORBIDDEN': [
      'Chưa đủ điều kiện gửi đơn',
      'ORCA chưa cho phép shop gửi đơn. Kiểm tra kích hoạt dịch vụ và quyền kết nối với ORCA; sau khi xử lý, chọn Gửi đơn = Có ở dòng đầu. Giữ nguyên mã đơn.',
    ],
    'AUTH.UNAUTHENTICATED': [
      'Cần kiểm tra kết nối',
      'Kết nối gửi đơn không xác thực được. Liên hệ ORCA kiểm tra kết nối; không tạo mã đơn mới.',
    ],
    'ORDERS.SELLER_NOT_ACTIVE': [
      'Cần kích hoạt dịch vụ',
      'Shop chưa kích hoạt dịch vụ ORCA. Hoàn tất hợp đồng và các điều kiện kích hoạt, rồi chọn Gửi đơn = Có ở dòng đầu. Giữ nguyên mã đơn.',
    ],
    'ORDERS.INVALID_PRODUCT': [
      'Cần sửa dữ liệu',
      'Sản phẩm không còn khả dụng trong danh mục shop. Kiểm tra mã SKU và trạng thái sản phẩm rồi gửi lại.',
    ],
    'ORDERS.IDEMPOTENCY_CONFLICT': [
      'Cần kiểm tra mã đơn',
      'Mã đơn đã được dùng với nội dung khác. Kiểm tra đơn cũ; chỉ dùng mã mới nếu đây là một đơn khác.',
    ],
  };
  const rejection =
    body?.success === false ? knownErrors[body.error?.code] : null;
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
      ? body.data.replayed
        ? 'Đơn đã tồn tại'
        : 'Đã tiếp nhận'
      : rejection
        ? rejection[0]
        : mapped.valid
          ? 'Chưa xác nhận'
          : 'Cần sửa dữ liệu',
    'Thông báo': accepted
      ? body.data.replayed
        ? 'Đơn đã tồn tại trên ORCA. Không tạo thêm đơn mới.'
        : 'ORCA đang xử lý đơn.'
      : rejection
        ? rejection[1]
        : mapped.valid
          ? 'Chưa nhận được xác nhận. Kiểm tra đơn và thử lại bằng cách chuyển Gửi đơn sang Không rồi Có. Giữ nguyên mã đơn.'
          : mapped.message ||
            (mapped.code === 'INVALID_ORDER_CODE'
              ? 'Giữ mã đơn đã tạo sẵn trong mẫu. Mã riêng tối đa 100 ký tự, dùng chữ không dấu, số và dấu chấm/gạch dưới/gạch ngang. Sửa mã rồi chuyển Gửi đơn sang Không rồi Có.'
              : 'Kiểm tra người nhận, số điện thoại, địa chỉ, sản phẩm, số lượng và giá ở tất cả dòng cùng mã đơn. Sửa dữ liệu rồi chọn Gửi đơn = Có ở dòng đầu.'),
  };
}
