import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import {
  validateAsnWebhook,
  matchAsnNotice,
} from './asn-notification-mapping.mjs';
const secret = 'synthetic-WF05-key-only';
const now = Date.parse('2026-10-14T14:00:00.000Z');
const payload = () => ({
  asnId: randomUUID(),
  asnCode: 'ASN-TEST',
  receiptId: randomUUID(),
  reviewId: randomUUID(),
  receiptVersion: 5,
  receivedQty: 5,
  acceptedQty: 3,
  quarantinedQty: 1,
  rejectedQty: 1,
});
function event(extra = {}) {
  return {
    eventId: randomUUID(),
    topic: 'asn.received',
    schemaVersion: 1,
    occurredAt: '2026-10-13T14:00:00.000Z',
    tenantId: randomUUID(),
    sentAt: new Date(now).toISOString(),
    data: payload(),
    ...extra,
  };
}
function signed(value) {
  const raw = JSON.stringify(value);
  const digest = createHmac('sha256', secret).update(raw).digest('hex');
  return {
    raw,
    digest,
    headers: {
      'x-orca-event-id': value.eventId,
      'x-orca-signature': `sha256=${digest}`,
    },
  };
}
test('accepts a freshly signed replay of an old physical event, then requires the authoritative summary', () => {
  const value = event(),
    s = signed(value);
  const result = validateAsnWebhook(s.headers, s.raw, s.digest, now);
  const notice = { id: value.eventId, payload: value.data, status: 'PENDING' };
  assert.deepEqual(
    matchAsnNotice({ success: true, data: notice }, result),
    notice,
  );
  assert.throws(() =>
    matchAsnNotice(
      {
        success: true,
        data: { ...notice, payload: { ...notice.payload, acceptedQty: 99 } },
      },
      result,
    ),
  );
});
test('rejects missing/tampered signatures before parsing without exposing secret or raw input', () => {
  const s = signed(event());
  for (const signature of [
    undefined,
    'sha256=' + '0'.repeat(64),
    'Bearer private-token',
  ])
    assert.throws(
      () =>
        validateAsnWebhook(
          { ...s.headers, 'x-orca-signature': signature },
          s.raw,
          s.digest,
          now,
        ),
      /^Error: WF05.INVALID_SIGNED_EVENT$/,
    );
  assert.throws(() =>
    validateAsnWebhook(
      s.headers,
      s.raw + ' ',
      createHmac('sha256', secret)
        .update(s.raw + ' ')
        .digest('hex'),
      now,
    ),
  );
});
test('rejects replay-window, forged event ID, another topic and private extra fields', () => {
  for (const extra of [
    { sentAt: new Date(now - 300001).toISOString() },
    { sentAt: new Date(now + 30001).toISOString() },
    { topic: 'receipt.reviewed' },
    { recipient: 'private@example.test' },
    { data: { ...payload(), cost: '100' } },
  ]) {
    const s = signed(event(extra));
    assert.throws(() => validateAsnWebhook(s.headers, s.raw, s.digest, now));
  }
  const s = signed(event());
  assert.throws(() =>
    validateAsnWebhook(
      { ...s.headers, 'x-orca-event-id': randomUUID() },
      s.raw,
      s.digest,
      now,
    ),
  );
});
test('export binds credential-backed raw HMAC and has bounded claim/outcome recovery without SMTP retry', async () => {
  const workflow = JSON.parse(
    await readFile(
      new URL('./workflows/orca-wf05-asn-received.json', import.meta.url),
    ),
  );
  const find = (name) => workflow.nodes.find((n) => n.name === name);
  assert.equal(workflow.active, false);
  assert.equal(find('Signed ASN event').parameters.options.rawBody, true);
  assert.equal(find('HMAC raw bytes').typeVersion, 2);
  assert.equal(find('HMAC raw bytes').parameters.binaryData, true);
  assert.equal(
    find('HMAC raw bytes').credentials.crypto.name,
    'ORCA ASN Webhook HMAC',
  );
  assert.equal(find('Send receipt email').retryOnFail, undefined);
  assert.equal(find('Claim receipt delivery').maxTries, 3);
  assert.equal(workflow.settings.saveDataErrorExecution, 'none');
  assert.equal(
    workflow.connections['Send receipt email'].main[1][0].node,
    'Record uncertain provider outcome',
  );
  assert.equal(
    workflow.nodes.some((n) => /postgres/i.test(n.type)),
    false,
  );
  assert.equal(JSON.stringify(workflow).includes(secret), false);
});

test('backend-triggered export uses the ASN integration credential and processes one claim at a time', async () => {
  const workflow = JSON.parse(
    await readFile(
      new URL(
        './workflows/orca-wf05-webhook-asn-received.json',
        import.meta.url,
      ),
    ),
  );
  const find = (name) => workflow.nodes.find((node) => node.name === name);
  const trigger = find('Receive ASN tickets from BE');
  assert.equal(workflow.active, false);
  assert.equal(trigger.parameters.path, 'orca-wf05-receipt-push');
  assert.equal(trigger.parameters.authentication, 'headerAuth');
  assert.equal(trigger.parameters.responseMode, 'responseNode');
  assert.equal(find('Process one ASN ticket').parameters.batchSize, 1);
  assert.equal(find('Send reviewed ASN email').retryOnFail, false);
  assert.deepEqual(
    workflow.nodes
      .filter((node) => node.type.endsWith('httpRequest'))
      .map((node) => [
        node.parameters.url,
        node.credentials.httpHeaderAuth.name,
      ]),
    ['claim', 'outcome', 'outcome'].map((route) => [
      `https://api.orcaaxis.tech/api/v1/asn-notification-edge/${route}`,
      'ORCA ASN Notification Edge',
    ]),
  );
  assert.equal(
    trigger.credentials.httpHeaderAuth.name,
    'ORCA ASN Notification Edge',
  );
  assert.equal(workflow.settings.saveDataErrorExecution, 'none');
  assert.equal(workflow.settings.saveDataSuccessExecution, 'none');
  assert.equal(workflow.settings.saveManualExecutions, false);
  assert.equal(JSON.stringify(workflow).includes('ORCA Seller JWT'), false);
  assert.equal(
    workflow.nodes.some((node) => /scheduleTrigger|postgres/i.test(node.type)),
    false,
  );
});
