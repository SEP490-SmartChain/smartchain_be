// Pure functions embedded verbatim in exported Code nodes; never read credentials or log PII.
export function mapOrderRow(row, storefront = false) {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const ref = /^[A-Za-z0-9._-]{1,128}$/;
  const money = /^(0|[1-9]\d{0,11})$/;
  if (
    !row ||
    typeof row !== 'object' ||
    typeof row.rowId !== 'string' ||
    !ref.test(row.rowId)
  ) {
    return {
      valid: false,
      writeback: false,
      code: 'INVALID_ROW_REFERENCE',
      rowId: '',
    };
  }
  if (!storefront && (row.ready !== 'YES' || row.orcaOrderId)) return null;
  const source = storefront ? row.order : row;
  if (!source || typeof source !== 'object' || Array.isArray(source))
    return {
      valid: false,
      writeback: true,
      code: 'INVALID_MAPPING',
      rowId: row.rowId,
    };
  const friendly = storefront && Object.hasOwn(source, 'provinceName');
  const productKey = friendly ? 'sku' : 'productId';
  const lengths = {
    externalOrderCode: 100,
    sourceChannel: 100,
    recipientName: 150,
    recipientPhone: 10,
    recipientAddress: 500,
    ...(friendly
      ? { provinceName: 150, wardName: 150 }
      : { toProvinceCode: 20, toWardCode: 20 }),
    codAmount: 12,
    declaredValue: 12,
    customerShippingFee: 12,
    shippingFeePayer: 9,
  };
  const payload = {};
  let valid = true;
  for (const [field, max] of Object.entries(lengths)) {
    const value = source[field];
    if (typeof value !== 'string' || !value.trim() || value.length > max)
      valid = false;
    else payload[field] = value;
  }
  let items;
  try {
    items = storefront ? source.items : JSON.parse(source.items);
  } catch {
    valid = false;
  }
  if (!Array.isArray(items) || items.length < 1 || items.length > 100)
    valid = false;
  else {
    const ids = new Set();
    items = items.map((item) => {
      if (
        !item ||
        typeof item !== 'object' ||
        Object.keys(item).some(
          (key) => ![productKey, 'qty', 'unitPrice'].includes(key),
        ) ||
        typeof item[productKey] !== 'string' ||
        (friendly
          ? !item.sku.trim() || item.sku.length > 100
          : !uuid.test(item.productId)) ||
        ids.has(item[productKey]) ||
        !Number.isInteger(item.qty) ||
        item.qty < 1 ||
        item.qty > 1000000 ||
        typeof item.unitPrice !== 'string' ||
        !money.test(item.unitPrice)
      )
        valid = false;
      ids.add(item?.[productKey]);
      return {
        [productKey]: item?.[productKey],
        qty: item?.qty,
        unitPrice: item?.unitPrice,
      };
    });
  }
  if (
    !/^0\d{9}$/.test(payload.recipientPhone ?? '') ||
    !['SENDER', 'RECIPIENT'].includes(payload.shippingFeePayer) ||
    ['codAmount', 'declaredValue', 'customerShippingFee'].some(
      (field) => !money.test(payload[field] ?? ''),
    )
  )
    valid = false;
  if (Object.hasOwn(source, 'paymentBreakdown')) {
    let payment = source.paymentBreakdown;
    if (!storefront && typeof payment === 'string') {
      try {
        payment = JSON.parse(payment);
      } catch {
        valid = false;
      }
    }
    const fields = [
      'discountAmount',
      'goodsPaidAmount',
      'shippingChargeAmount',
      'shippingPaidAmount',
    ];
    if (
      !payment ||
      typeof payment !== 'object' ||
      Array.isArray(payment) ||
      Object.keys(payment).length !== 4 ||
      fields.some(
        (k) => typeof payment[k] !== 'string' || !money.test(payment[k]),
      )
    )
      valid = false;
    else
      payload.paymentBreakdown = Object.fromEntries(
        fields.map((k) => [k, payment[k]]),
      );
  }
  const extras = Object.keys(source).filter(
    (key) =>
      !Object.hasOwn(lengths, key) &&
      key !== 'items' &&
      key !== 'paymentBreakdown',
  );
  if (storefront && extras.length) valid = false;
  return valid
    ? {
        valid: true,
        writeback: true,
        rowId: row.rowId,
        payload: { ...payload, items },
        ...(friendly ? { entry: true } : {}),
      }
    : {
        valid: false,
        writeback: true,
        rowId: row.rowId,
        code: 'INVALID_MAPPING',
      };
}

export function sheetOrderResult(mapped, response) {
  const body = response?.body ?? response;
  const accepted =
    body?.success === true &&
    body.data?.status === 'RECEIVED' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      body.data?.orderId ?? '',
    );
  return {
    rowId: mapped.rowId,
    orcaOrderId: accepted ? body.data.orderId : '',
    orcaStatus: accepted
      ? 'RECEIVED'
      : mapped.valid
        ? 'RETRY_REQUIRED'
        : 'REJECTED',
    orcaError: accepted ? '' : (mapped.code ?? 'INGEST_NOT_CONFIRMED'),
  };
}
