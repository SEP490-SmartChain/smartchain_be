// SS-1273 / SS-1317 storefront side: what a sales channel keeps after WF-07/WF-08 deliveries.
// Deliveries are at-least-once and may arrive out of order, so every update is deduplicated by
// eventId and ordered by its business clock (shipment eventTime, stock version).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const MAX_EVENTS = 10000;

function text(value) {
  return (
    typeof value === 'string' && value.trim().length > 0 && value.length <= 200
  );
}

export function isShipmentUpdate(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    [
      'eventId',
      'tenantId',
      'orderId',
      'fulfillmentOrderId',
      'shipmentId',
    ].every((key) => UUID.test(value[key] ?? '')) &&
    text(value.carrierCode) &&
    text(value.status) &&
    UTC.test(value.eventTime ?? '') &&
    Number.isFinite(Date.parse(value.eventTime))
  );
}

export function isStockUpdate(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    ['eventId', 'tenantId', 'productId'].every((key) =>
      UUID.test(value[key] ?? ''),
    ) &&
    typeof value.sku === 'string' &&
    value.sku.length > 0 &&
    value.sku.length <= 100 &&
    Number.isSafeInteger(value.availableQty) &&
    value.availableQty >= 0 &&
    Number.isSafeInteger(value.version) &&
    value.version >= 1
  );
}

export function createChannelState() {
  const seenEvents = new Set();
  const shipments = new Map();
  const stock = new Map();
  const remember = (eventId) => {
    seenEvents.add(eventId);
    // Bounded memory for a long-running demo; versions still reject anything older.
    if (seenEvents.size > MAX_EVENTS)
      seenEvents.delete(seenEvents.values().next().value);
  };
  return {
    applyShipment(update) {
      if (seenEvents.has(update.eventId))
        return { applied: false, reason: 'DUPLICATE' };
      remember(update.eventId);
      const key = `${update.tenantId}:${update.shipmentId}`;
      const current = shipments.get(key);
      if (
        current &&
        Date.parse(current.eventTime) >= Date.parse(update.eventTime)
      )
        return { applied: false, reason: 'STALE' };
      shipments.set(key, {
        tenantId: update.tenantId,
        orderId: update.orderId,
        fulfillmentOrderId: update.fulfillmentOrderId,
        shipmentId: update.shipmentId,
        carrierCode: update.carrierCode,
        status: update.status,
        eventTime: update.eventTime,
      });
      return { applied: true };
    },
    applyStock(update) {
      if (seenEvents.has(update.eventId))
        return { applied: false, reason: 'DUPLICATE' };
      remember(update.eventId);
      const key = `${update.tenantId}:${update.productId}`;
      const current = stock.get(key);
      if (current && current.version >= update.version)
        return { applied: false, reason: 'STALE' };
      stock.set(key, {
        tenantId: update.tenantId,
        productId: update.productId,
        sku: update.sku,
        availableQty: update.availableQty,
        version: update.version,
      });
      return { applied: true };
    },
    snapshot() {
      return {
        shipments: [...shipments.values()].sort((a, b) =>
          b.eventTime.localeCompare(a.eventTime),
        ),
        stock: [...stock.values()].sort((a, b) => a.sku.localeCompare(b.sku)),
      };
    },
  };
}
