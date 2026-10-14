// Shared by export generation and runtime tests. No credentials or browser state.
export function validateAsnWebhook(
  headers,
  raw,
  computedHmac,
  nowMs = Date.now(),
) {
  const fail = () => {
    throw new Error('WF05.INVALID_SIGNED_EVENT');
  };
  const record = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const uuid = (v) =>
    typeof v === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      v,
    );
  const utc = (v) =>
    typeof v === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v) &&
    Number.isFinite(Date.parse(v));
  const exact = (v, keys) =>
    record(v) &&
    Object.keys(v).length === keys.length &&
    Object.keys(v).every((key) => keys.includes(key));
  if (
    !record(headers) ||
    typeof raw !== 'string' ||
    raw.length > 65536 ||
    typeof computedHmac !== 'string'
  )
    fail();
  const signature = headers['x-smartchain-signature'];
  if (
    typeof signature !== 'string' ||
    !/^sha256=[0-9a-f]{64}$/.test(signature) ||
    !/^[0-9a-f]{64}$/.test(computedHmac)
  )
    fail();
  // Fixed-length comparison after format validation, without exposing credential material to Code.
  let mismatch = 0;
  for (let i = 0; i < 64; i++)
    mismatch |= signature.charCodeAt(i + 7) ^ computedHmac.charCodeAt(i);
  if (mismatch) fail();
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
    event.topic !== 'asn.received' ||
    event.schemaVersion !== 1 ||
    !uuid(event.eventId) ||
    !uuid(event.tenantId) ||
    headers['x-orca-event-id'] !== event.eventId ||
    !utc(event.sentAt) ||
    !utc(event.occurredAt) ||
    Date.parse(event.sentAt) < nowMs - 300000 ||
    Date.parse(event.sentAt) > nowMs + 30000 ||
    Date.parse(event.occurredAt) > Date.parse(event.sentAt)
  )
    fail();
  const p = event.data;
  if (
    !exact(p, [
      'asnId',
      'asnCode',
      'receiptId',
      'reviewId',
      'receiptVersion',
      'receivedQty',
      'acceptedQty',
      'quarantinedQty',
      'rejectedQty',
    ]) ||
    !uuid(p.asnId) ||
    !uuid(p.receiptId) ||
    !uuid(p.reviewId) ||
    typeof p.asnCode !== 'string' ||
    !p.asnCode.length ||
    p.asnCode.length > 80 ||
    !Number.isSafeInteger(p.receiptVersion) ||
    p.receiptVersion < 1 ||
    !['receivedQty', 'acceptedQty', 'quarantinedQty', 'rejectedQty'].every(
      (k) => Number.isSafeInteger(p[k]) && p[k] >= 0,
    ) ||
    p.receivedQty !== p.acceptedQty + p.quarantinedQty + p.rejectedQty
  )
    fail();
  return { id: event.eventId, payload: p };
}
export function matchAsnNotice(response, signed) {
  if (
    !response ||
    response.success !== true ||
    !response.data ||
    response.data.id !== signed.id ||
    !['PENDING', 'CLAIMED', 'DELIVERED', 'FAILED', 'UNKNOWN'].includes(
      response.data.status,
    ) ||
    Object.keys(signed.payload).some(
      (key) => response.data.payload?.[key] !== signed.payload[key],
    ) ||
    Object.keys(response.data.payload ?? {}).length !==
      Object.keys(signed.payload).length
  )
    throw new Error('WF05.NOTICE_SCOPE_MISMATCH');
  return response.data;
}
