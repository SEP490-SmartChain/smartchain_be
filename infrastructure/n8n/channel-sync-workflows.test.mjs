import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  channelAcknowledged,
  validateShipmentWebhook,
  validateStockWebhook,
} from './channel-sync-mapping.mjs';
import { createMockchannelServer } from '../mockchannel/server.mjs';

const secret = 'synthetic-test-secret';
const now = Date.parse('2026-10-22T03:00:00.000Z');

// n8n computes the HMAC over the raw bytes it received (Crypto node), so a tampered body gets its own digest.
const digest = (raw) => createHmac('sha256', secret).update(raw).digest('hex');

function signed(event) {
  const raw = JSON.stringify(event);
  const hmac = createHmac('sha256', secret).update(raw).digest('hex');
  return {
    raw,
    hmac,
    headers: {
      'x-orca-signature': `sha256=${hmac}`,
      'x-orca-event-id': event.eventId,
    },
  };
}

function shipmentEvent(overrides = {}) {
  return {
    eventId: randomUUID(),
    topic: 'shipment.status_changed',
    schemaVersion: 1,
    occurredAt: '2026-10-22T02:59:00.000Z',
    tenantId: randomUUID(),
    sentAt: '2026-10-22T03:00:00.000Z',
    data: {
      shipmentId: randomUUID(),
      fulfillmentOrderId: randomUUID(),
      orderId: randomUUID(),
      carrierCode: 'GHN',
      externalEventId: 'evt-1',
      eventTime: '2026-10-22T02:58:00.000Z',
      previousStatus: 'IN_TRANSIT',
      status: 'DELIVERED',
      correlationId: 'c-1',
    },
    ...overrides,
  };
}

function stockEvent(overrides = {}) {
  return {
    eventId: randomUUID(),
    topic: 'stock.available_changed',
    schemaVersion: 1,
    occurredAt: '2026-10-22T02:59:00.000Z',
    tenantId: randomUUID(),
    sentAt: '2026-10-22T03:00:00.000Z',
    data: {
      productId: randomUUID(),
      sku: 'SKU-1',
      availableQty: 9,
      version: 4,
    },
    ...overrides,
  };
}

test('WF-07 accepts a signed shipment event and projects only channel fields', () => {
  const event = shipmentEvent();
  const { raw, hmac, headers } = signed(event);

  const update = validateShipmentWebhook(headers, raw, hmac, now);

  assert.deepEqual(update, {
    eventId: event.eventId,
    tenantId: event.tenantId,
    orderId: event.data.orderId,
    fulfillmentOrderId: event.data.fulfillmentOrderId,
    shipmentId: event.data.shipmentId,
    carrierCode: 'GHN',
    status: 'DELIVERED',
    eventTime: event.data.eventTime,
  });
});

test('WF-07 rejects forged, tampered, replayed and malformed shipment events', () => {
  const event = shipmentEvent();
  const { raw, hmac, headers } = signed(event);
  const reject = (h, r, c, at = now) =>
    assert.throws(
      () => validateShipmentWebhook(h, r, c, at),
      /WF07.INVALID_SIGNED_EVENT/,
    );

  reject(headers, raw, '0'.repeat(64));
  const tampered = raw.replace('DELIVERED', 'RETURNED');
  reject(headers, tampered, digest(tampered));
  reject(headers, raw, hmac, now + 10 * 60 * 1000);
  reject({ ...headers, 'x-orca-event-id': randomUUID() }, raw, hmac);
  const extra = signed({ ...event, injected: true });
  reject(extra.headers, extra.raw, extra.hmac);
  const wrongTopic = signed({ ...event, topic: 'asn.received' });
  reject(wrongTopic.headers, wrongTopic.raw, wrongTopic.hmac);
});

test('WF-08 accepts a signed stock event and rejects on-hand style or tampered payloads', () => {
  const event = stockEvent();
  const ok = signed(event);
  assert.deepEqual(validateStockWebhook(ok.headers, ok.raw, ok.hmac, now), {
    eventId: event.eventId,
    tenantId: event.tenantId,
    productId: event.data.productId,
    sku: 'SKU-1',
    availableQty: 9,
    version: 4,
  });

  for (const data of [
    { ...event.data, availableQty: -1 },
    { ...event.data, version: 0 },
    { ...event.data, onHandQty: 12 },
  ]) {
    const bad = signed({ ...event, data });
    assert.throws(
      () => validateStockWebhook(bad.headers, bad.raw, bad.hmac, now),
      /WF08.INVALID_SIGNED_EVENT/,
    );
  }
  assert.throws(
    () =>
      validateStockWebhook(
        ok.headers,
        ok.raw.replace('"SKU-1"', '"SKU-2"'),
        digest(ok.raw.replace('"SKU-1"', '"SKU-2"')),
        now,
      ),
    /WF08.INVALID_SIGNED_EVENT/,
  );
});

test('only a 2xx channel answer with an applied flag is a durable acknowledgement', () => {
  assert.equal(channelAcknowledged(200, { applied: true }), true);
  assert.equal(
    channelAcknowledged(200, { applied: false, reason: 'STALE' }),
    true,
  );
  assert.equal(channelAcknowledged(200, {}), false);
  assert.equal(channelAcknowledged(503, { applied: true }), false);
  assert.equal(channelAcknowledged(undefined, null), false);
});

for (const [file, path, verifier] of [
  [
    'orca-wf07-shipment-status.json',
    'orca/shipment-status',
    'validateShipmentWebhook',
  ],
  [
    'orca-wf08-available-stock.json',
    'orca/available-stock',
    'validateStockWebhook',
  ],
]) {
  test(`${file} is inactive, verifies raw bytes, keeps no execution data and asks ORCA to retry on channel failure`, async () => {
    const wf = JSON.parse(
      await readFile(new URL(`./workflows/${file}`, import.meta.url), 'utf8'),
    );
    const byName = new Map(wf.nodes.map((node) => [node.name, node]));
    const webhook = byName.get('Signed ORCA event');

    assert.equal(wf.active, false);
    assert.equal(webhook.parameters.path, path);
    assert.equal(webhook.parameters.options.rawBody, true);
    assert.equal(byName.get('HMAC raw bytes').parameters.type, 'SHA256');
    assert.ok(
      wf.nodes.some((node) =>
        node.parameters.jsCode?.includes(`function ${verifier}`),
      ),
    );
    assert.equal(
      byName.get('Reject invalid event').parameters.options.responseCode,
      401,
    );
    assert.equal(
      byName.get('Ask ORCA to retry').parameters.options.responseCode,
      503,
    );
    assert.deepEqual(
      wf.connections['Durable channel ACK?'].main.map((out) => out[0].node),
      ['Acknowledge ORCA delivery', 'Ask ORCA to retry'],
    );
    assert.equal(wf.settings.saveDataSuccessExecution, 'none');
    assert.equal(wf.settings.saveDataErrorExecution, 'none');
    assert.doesNotMatch(JSON.stringify(wf), /synthetic|password|Bearer /i);
  });
}

async function withServer(run) {
  const config = {
    endpoint: 'http://127.0.0.1:5678/webhook/orca/mockchannel/orders',
    token: 'mockchannel-token-123456',
    productId: randomUUID(),
    productName: 'Demo',
    port: 0,
    listenHost: '127.0.0.1',
  };
  const server = createMockchannelServer(config, async () => {
    throw new Error('no upstream in this test');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(base, config.token);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('mockchannel applies WF-07/WF-08 updates once, in business order, with the channel token', async () => {
  await withServer(async (base, token) => {
    const post = (path, body, headers = { 'X-Mockchannel-Token': token }) =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
    const event = shipmentEvent();
    const delivered = {
      eventId: event.eventId,
      tenantId: event.tenantId,
      orderId: event.data.orderId,
      fulfillmentOrderId: event.data.fulfillmentOrderId,
      shipmentId: event.data.shipmentId,
      carrierCode: 'GHN',
      status: 'DELIVERED',
      eventTime: '2026-10-22T02:58:00.000Z',
    };

    assert.equal(
      (await post('/channel/shipment-events', delivered, {})).status,
      401,
    );
    assert.equal(
      (
        await post('/channel/shipment-events', delivered, {
          'X-Mockchannel-Token': 'wrong-token-xxxxxxx',
        })
      ).status,
      401,
    );
    assert.equal(
      (await post('/channel/shipment-events', { ...delivered, status: '' }))
        .status,
      400,
    );
    assert.deepEqual(
      await (await post('/channel/shipment-events', delivered)).json(),
      { applied: true },
    );
    assert.deepEqual(
      await (await post('/channel/shipment-events', delivered)).json(),
      {
        applied: false,
        reason: 'DUPLICATE',
      },
    );
    const late = {
      ...delivered,
      eventId: randomUUID(),
      status: 'IN_TRANSIT',
      eventTime: '2026-10-22T01:00:00.000Z',
    };
    assert.deepEqual(
      await (await post('/channel/shipment-events', late)).json(),
      {
        applied: false,
        reason: 'STALE',
      },
    );

    const stock = {
      eventId: randomUUID(),
      tenantId: event.tenantId,
      productId: randomUUID(),
      sku: 'SKU-1',
      availableQty: 5,
      version: 2,
    };
    assert.deepEqual(
      await (await post('/channel/stock-events', stock)).json(),
      { applied: true },
    );
    const older = {
      ...stock,
      eventId: randomUUID(),
      availableQty: 9,
      version: 1,
    };
    assert.deepEqual(
      await (await post('/channel/stock-events', older)).json(),
      {
        applied: false,
        reason: 'STALE',
      },
    );

    const state = await (await fetch(`${base}/channel/state`)).json();
    assert.equal(state.shipments.length, 1);
    assert.equal(state.shipments[0].status, 'DELIVERED');
    assert.deepEqual(
      state.stock.map((item) => [item.sku, item.availableQty, item.version]),
      [['SKU-1', 5, 2]],
    );
  });
});
