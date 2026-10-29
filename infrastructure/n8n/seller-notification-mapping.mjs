// Closed edge projections. Credentials stay in n8n credential nodes, never input events.
export function validateSellerNotification(
  headers,
  raw,
  computedHmac,
  safeEqual,
  now = Date.now(),
) {
  const fail = () => {
    throw new Error('SS1035.INVALID_SIGNED_EVENT');
  };
  const record = (value) =>
    value && typeof value === 'object' && !Array.isArray(value);
  const uuid = (value) =>
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    );
  const utc = (value) =>
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value));
  const exact = (value, keys) =>
    record(value) &&
    Object.keys(value).length === keys.length &&
    Object.keys(value).every((key) => keys.includes(key));
  const signature = headers?.['x-orca-signature'];
  if (
    typeof raw !== 'string' ||
    Buffer.byteLength(raw, 'utf8') > 65536 ||
    typeof signature !== 'string' ||
    !/^sha256=[0-9a-f]{64}$/.test(signature) ||
    typeof computedHmac !== 'string' ||
    !/^[0-9a-f]{64}$/.test(computedHmac) ||
    !safeEqual(
      Buffer.from(signature.slice(7), 'hex'),
      Buffer.from(computedHmac, 'hex'),
    )
  )
    fail();
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    fail();
  }
  if (
    !exact(event, [
      'eventId',
      'topic',
      'schemaVersion',
      'occurredAt',
      'tenantId',
      'sentAt',
      'data',
    ]) ||
    event.topic !== event.data?.topic ||
    event.schemaVersion !== 1 ||
    !uuid(event.eventId) ||
    !uuid(event.tenantId) ||
    headers['x-orca-event-id'] !== event.eventId ||
    !utc(event.sentAt) ||
    !utc(event.occurredAt) ||
    Date.parse(event.sentAt) < now - 300000 ||
    Date.parse(event.sentAt) > now + 30000 ||
    event.occurredAt > event.sentAt
  )
    fail();
  const p = event.data;
  if (
    !exact(p, [
      'topic',
      'resourceId',
      'sourceVersion',
      'occurredAt',
      'notBefore',
      'expiresAt',
    ]) ||
    ![
      'invoice.issued',
      'invoice.due_soon',
      'payout.sent',
      'payout.approved',
      'payout.review_reminder',
      'order.on_hold',
      'order.backorder',
      'order.hold_reminder',
      'order.backorder_followup',
    ].includes(p.topic) ||
    !uuid(p.resourceId) ||
    typeof p.sourceVersion !== 'string' ||
    !p.sourceVersion.length ||
    p.sourceVersion.length > 100 ||
    !utc(p.occurredAt) ||
    !utc(p.notBefore) ||
    (p.expiresAt !== null && (!utc(p.expiresAt) || p.expiresAt <= p.notBefore))
  )
    fail();
  return { id: event.eventId, payload: p };
}
export function matchSellerNotification(response, signed) {
  const row = response?.data;
  if (
    response?.success !== true ||
    !row ||
    row.id !== signed.id ||
    Object.keys(row.payload ?? {}).length !==
      Object.keys(signed.payload).length ||
    Object.keys(signed.payload).some(
      (key) => signed.payload[key] !== row.payload?.[key],
    )
  )
    throw new Error('SS1035.NOTICE_SCOPE_MISMATCH');
  return row;
}
export function sellerNotificationMessage(claim, family) {
  const titles = {
    'invoice.issued': 'Hóa đơn ORCA đã phát hành',
    'invoice.due_soon': 'Hóa đơn ORCA đến hạn sau 2 ngày',
    'payout.sent': 'Bảng kê ORCA đang chờ bạn xác nhận',
    'payout.approved': 'Bảng kê ORCA đã được duyệt',
    'payout.review_reminder': 'Nhắc xác nhận bảng kê trước hạn tối nay',
    'order.on_hold': 'Đơn hàng ORCA đang được giữ để kiểm tra',
    'order.backorder': 'Đơn hàng ORCA đang chờ đủ hàng',
    'order.hold_reminder': 'Nhắc kiểm tra đơn hàng đang giữ sau 24 giờ',
    'order.backorder_followup': 'Đơn hàng vẫn đang chờ hàng sau 24 giờ',
  };
  const row = claim?.data;
  if (
    claim?.success !== true ||
    row?.shouldSend !== true ||
    row.family !== family ||
    !titles[row.payload?.topic] ||
    typeof row.recipient !== 'string' ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.recipient) ||
    typeof row.link !== 'string'
  )
    throw new Error('SS1035.INVALID_CLAIM');
  const id = row.payload.resourceId;
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id))
    throw new Error('SS1035.INVALID_LINK');
  const path = row.payload.topic.startsWith('invoice.')
    ? `/billing?invoiceId=${id}`
    : row.payload.topic.startsWith('payout.')
      ? `/statements?statementId=${id}`
      : `/orders?orderId=${id}`;
  const origin = row.link.endsWith(path) ? row.link.slice(0, -path.length) : '';
  if (
    !/^https:\/\/[a-z0-9.-]+(?::[0-9]{1,5})?$/i.test(origin) &&
    !/^http:\/\/(localhost|127\.0\.0\.1)(?::[0-9]{1,5})?$/.test(origin)
  )
    throw new Error('SS1035.INVALID_LINK');
  const text = `${titles[row.payload.topic]}\nMã chứng từ/đơn: ${row.payload.resourceId}\n${row.payload.topic.startsWith('payout.') ? 'Duyệt bảng kê chưa phải bằng chứng chuyển tiền. Xác nhận hoặc khiếu nại từng dòng trong tài khoản ORCA.\n' : row.payload.topic.startsWith('order.') ? 'Kiểm tra lý do và thao tác được phép trong ORCA. Thông báo không tự hủy đơn, giữ hàng hay bỏ qua kiểm tra COD/công nợ.\n' : 'Thông tin thanh toán hiện hành nằm trong tài khoản ORCA. Email không xác nhận đã thanh toán.\n'}Đăng nhập ORCA: ${row.link}`;
  return { recipient: row.recipient, subject: titles[row.payload.topic], text };
}

// Each execution receives a fresh, bounded Owner session through native HTTP credentials.
// Never returns the password, refresh cookie or full user profile to downstream nodes.
export function sellerNotificationSession(response) {
  const data = response?.data,
    user = data?.user;
  if (
    response?.success !== true ||
    user?.actorScope !== 'TENANT' ||
    typeof user.tenantId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      user.tenantId,
    ) ||
    !Array.isArray(user.roles) ||
    !user.roles.includes('SELLER_OWNER') ||
    user.roles.some(
      (role) => !['SELLER_OWNER', 'SELLER_STAFF'].includes(role),
    ) ||
    typeof data.accessToken !== 'string' ||
    data.accessToken.length < 16 ||
    data.accessToken.length > 4096 ||
    /\s/.test(data.accessToken) ||
    !Number.isInteger(data.expiresIn) ||
    data.expiresIn < 180 ||
    data.expiresIn > 900
  )
    throw new Error('SS1035.OWNER_SESSION_REQUIRED');
  return { accessToken: data.accessToken };
}
