// SS-1273 / SS-1317: shared by WF-07/WF-08 exports and their tests. No credentials or browser state.
// Each function is serialized into an n8n Code node, so it must stay self-contained.

export function validateShipmentWebhook(
  headers,
  raw,
  computedHmac,
  nowMs = Date.now(),
) {
  const fail = () => {
    throw new Error('WF07.INVALID_SIGNED_EVENT');
  };
  const record = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const uuid = (v) =>
    typeof v === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  const utc = (v) =>
    typeof v === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(v) &&
    Number.isFinite(Date.parse(v));
  const text = (v) =>
    typeof v === 'string' && v.trim().length > 0 && v.length <= 200;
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
  const signature = headers['x-orca-signature'];
  if (
    typeof signature !== 'string' ||
    !/^sha256=[0-9a-f]{64}$/.test(signature) ||
    !/^[0-9a-f]{64}$/.test(computedHmac)
  )
    fail();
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
    !['shipment.status_changed', 'shipment.returned'].includes(event.topic) ||
    event.schemaVersion !== 1 ||
    !uuid(event.eventId) ||
    !uuid(event.tenantId) ||
    headers['x-orca-event-id'] !== event.eventId ||
    !utc(event.sentAt) ||
    !utc(event.occurredAt) ||
    Date.parse(event.sentAt) < nowMs - 300000 ||
    Date.parse(event.sentAt) > nowMs + 30000
  )
    fail();
  const p = event.data;
  if (
    !record(p) ||
    !uuid(p.shipmentId) ||
    !uuid(p.orderId) ||
    !uuid(p.fulfillmentOrderId) ||
    !text(p.carrierCode) ||
    !text(p.status) ||
    !text(p.previousStatus) ||
    !utc(p.eventTime)
  )
    fail();
  return {
    eventId: event.eventId,
    tenantId: event.tenantId,
    orderId: p.orderId,
    fulfillmentOrderId: p.fulfillmentOrderId,
    shipmentId: p.shipmentId,
    carrierCode: p.carrierCode,
    status: p.status,
    eventTime: p.eventTime,
  };
}

export function validateStockWebhook(
  headers,
  raw,
  computedHmac,
  nowMs = Date.now(),
) {
  const fail = () => {
    throw new Error('WF08.INVALID_SIGNED_EVENT');
  };
  const record = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const uuid = (v) =>
    typeof v === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
  const utc = (v) =>
    typeof v === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(v) &&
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
  const signature = headers['x-orca-signature'];
  if (
    typeof signature !== 'string' ||
    !/^sha256=[0-9a-f]{64}$/.test(signature) ||
    !/^[0-9a-f]{64}$/.test(computedHmac)
  )
    fail();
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
    event.topic !== 'stock.available_changed' ||
    event.schemaVersion !== 1 ||
    !uuid(event.eventId) ||
    !uuid(event.tenantId) ||
    headers['x-orca-event-id'] !== event.eventId ||
    !utc(event.sentAt) ||
    !utc(event.occurredAt) ||
    Date.parse(event.sentAt) < nowMs - 300000 ||
    Date.parse(event.sentAt) > nowMs + 30000
  )
    fail();
  const p = event.data;
  if (
    !exact(p, ['productId', 'sku', 'availableQty', 'version']) ||
    !uuid(p.productId) ||
    typeof p.sku !== 'string' ||
    !p.sku.length ||
    p.sku.length > 100 ||
    !Number.isSafeInteger(p.availableQty) ||
    p.availableQty < 0 ||
    !Number.isSafeInteger(p.version) ||
    p.version < 1
  )
    fail();
  return {
    eventId: event.eventId,
    tenantId: event.tenantId,
    productId: p.productId,
    sku: p.sku,
    availableQty: p.availableQty,
    version: p.version,
  };
}

// Channel ACK contract: only 2xx with {applied:boolean} is durable; anything else must be retried
// by ORCA fanout, so the webhook answers 503 instead of acknowledging.
export function channelAcknowledged(statusCode, body) {
  return (
    Number.isInteger(statusCode) &&
    statusCode >= 200 &&
    statusCode < 300 &&
    body !== null &&
    typeof body === 'object' &&
    typeof body.applied === 'boolean'
  );
}
