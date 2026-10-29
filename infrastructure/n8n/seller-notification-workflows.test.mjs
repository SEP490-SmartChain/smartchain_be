import assert from 'node:assert/strict';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  validateSellerNotification,
  matchSellerNotification,
  sellerNotificationMessage,
  sellerNotificationSession,
} from './seller-notification-mapping.mjs';

const now = Date.parse('2026-11-03T00:00:00.000Z');
function event(topic = 'payout.sent') {
  return {
    eventId: randomUUID(),
    topic,
    schemaVersion: 1,
    occurredAt: new Date(now - 1000).toISOString(),
    tenantId: randomUUID(),
    sentAt: new Date(now).toISOString(),
    data: {
      topic,
      resourceId: randomUUID(),
      sourceVersion: '1',
      occurredAt: new Date(now - 86400000).toISOString(),
      notBefore: new Date(now - 86400000).toISOString(),
      expiresAt: null,
    },
  };
}
function signed(value) {
  const raw = JSON.stringify(value),
    digest = createHmac('sha256', 'synthetic-key-only')
      .update(raw)
      .digest('hex');
  return {
    raw,
    digest,
    headers: {
      'x-orca-event-id': value.eventId,
      'x-orca-signature': `sha256=${digest}`,
    },
  };
}
test('accepts all closed SS1035 business topics, then requires an authoritative same-seller notice', () => {
  for (const topic of [
    'invoice.issued',
    'invoice.due_soon',
    'payout.sent',
    'payout.approved',
    'payout.review_reminder',
    'order.on_hold',
    'order.backorder',
    'order.hold_reminder',
    'order.backorder_followup',
  ]) {
    const value = event(topic),
      s = signed(value),
      result = validateSellerNotification(
        s.headers,
        s.raw,
        s.digest,
        timingSafeEqual,
        now,
      );
    const row = { id: value.eventId, payload: value.data };
    assert.deepEqual(
      matchSellerNotification({ success: true, data: row }, result),
      row,
    );
    assert.throws(
      () =>
        matchSellerNotification(
          { success: true, data: { ...row, id: randomUUID() } },
          result,
        ),
      /NOTICE_SCOPE_MISMATCH/,
    );
  }
});
test('rejects altered signatures, unsigned event IDs, stale and future timestamps before delivery', () => {
  const value = event(),
    s = signed(value);
  for (const headers of [
    { ...s.headers, 'x-orca-signature': 'sha256=' + '0'.repeat(64) },
    { ...s.headers, 'x-orca-event-id': randomUUID() },
    {},
  ])
    assert.throws(
      () =>
        validateSellerNotification(
          headers,
          s.raw,
          s.digest,
          timingSafeEqual,
          now,
        ),
      /INVALID_SIGNED_EVENT/,
    );
  for (const sentAt of [
    new Date(now - 300001).toISOString(),
    new Date(now + 30001).toISOString(),
  ]) {
    const a = signed({ ...value, sentAt });
    assert.throws(() =>
      validateSellerNotification(
        a.headers,
        a.raw,
        a.digest,
        timingSafeEqual,
        now,
      ),
    );
  }
});
test('rejects customer/recipient fields and mismatched business topics even when freshly signed', () => {
  for (const value of [
    { ...event(), topic: 'invoice.issued' },
    (() => {
      const e = event();
      e.data.recipient = 'attacker@example.test';
      return e;
    })(),
    { ...event(), tenantId: 'invalid' },
  ]) {
    const s = signed(value);
    assert.throws(() =>
      validateSellerNotification(
        s.headers,
        s.raw,
        s.digest,
        timingSafeEqual,
        now,
      ),
    );
  }
});
test('creates approval and review messages without implying payment or executing a command', () => {
  for (const topic of [
    'payout.approved',
    'payout.sent',
    'payout.review_reminder',
  ]) {
    const e = event(topic),
      claim = {
        success: true,
        data: {
          shouldSend: true,
          family: 'BILLING',
          payload: e.data,
          recipient: 'synthetic@example.test',
          link: `https://portal.example.test/statements?statementId=${e.data.resourceId}`,
        },
      };
    const msg = sellerNotificationMessage(claim, 'BILLING');
    assert.match(msg.text, /chưa phải bằng chứng chuyển tiền/);
    assert.match(msg.text, /Đăng nhập ORCA/);
    assert.throws(() =>
      sellerNotificationMessage(
        { ...claim, data: { ...claim.data, shouldSend: false } },
        'BILLING',
      ),
    );
    assert.throws(() => sellerNotificationMessage(claim, 'ORDERS'));
  }
});
for (const number of ['11', '13'])
  test(`WF-${number} export is inactive, bounded, credential-scoped and never retries SMTP`, async () => {
    const wf = JSON.parse(
      await readFile(
        new URL(
          `./workflows/orca-wf${number}-seller-notifications.json`,
          import.meta.url,
        ),
      ),
    );
    assert.equal(wf.active, false);
    assert.equal(wf.settings.saveDataErrorExecution, 'none');
    assert.equal(wf.settings.saveDataSuccessExecution, 'none');
    assert.equal(
      wf.nodes.find((n) => n.name === 'Send seller email').retryOnFail,
      false,
    );
    assert.ok(
      wf.nodes.some((n) => n.name === 'Capture current seller intents'),
    );
    assert.ok(
      wf.nodes.some((n) => n.name === 'Record uncertain provider outcome'),
    );
    assert.ok(
      wf.nodes
        .find((n) => n.name === 'Verify signed notice')
        .parameters.jsCode.includes('timingSafeEqual'),
    );
    assert.equal(
      wf.nodes.some((n) => /postgres|mysql|mongodb/i.test(n.type)),
      false,
    );
    for (const n of wf.nodes.filter((n) => n.type.endsWith('.httpRequest'))) {
      if (n.name === 'Authenticate Seller Owner') {
        assert.equal(n.credentials.httpCustomAuth.name, 'ORCA Seller Login');
        assert.deepEqual(JSON.parse(n.parameters.jsonBody), {
          shortSession: true,
        });
        assert.equal(n.retryOnFail, false);
      } else {
        assert.equal(n.credentials, undefined);
        assert.match(
          n.parameters.headerParameters.parameters[0].value,
          /Owner API session/,
        );
      }
      assert.equal(
        n.parameters.options.redirect.redirect.followRedirects,
        false,
      );
      assert.ok(n.parameters.options.timeout <= 10000);
    }
    const body = JSON.stringify(wf);
    assert.equal(body.includes('DATABASE_URL'), false);
    assert.equal(body.includes('operationKey'), false);
  });

test('fresh session projection rejects Staff, platform, mixed roles and invalid tokens without leaking credentials', () => {
  const response = {
    success: true,
    data: {
      accessToken: 'synthetic-owner-only',
      expiresIn: 900,
      user: {
        tenantId: '10350000-0000-4000-8000-000000000001',
        actorScope: 'TENANT',
        roles: ['SELLER_OWNER'],
        password: 'never-forward',
      },
    },
  };
  assert.deepEqual(sellerNotificationSession(response), {
    accessToken: 'synthetic-owner-only',
  });
  for (const user of [
    { ...response.data.user, roles: ['SELLER_STAFF'] },
    { ...response.data.user, actorScope: 'PLATFORM' },
    { ...response.data.user, roles: ['SELLER_OWNER', 'ORCA_ADMIN'] },
    { ...response.data.user, tenantId: null },
  ])
    assert.throws(
      () =>
        sellerNotificationSession({
          ...response,
          data: { ...response.data, user },
        }),
      /OWNER_SESSION_REQUIRED/,
    );
  for (const data of [
    { ...response.data, accessToken: 'invalid token' },
    { ...response.data, expiresIn: 120 },
    { ...response.data, expiresIn: 3600 },
  ])
    assert.throws(
      () => sellerNotificationSession({ ...response, data }),
      /OWNER_SESSION_REQUIRED/,
    );
  assert.throws(
    () => sellerNotificationSession({ success: false }),
    /OWNER_SESSION_REQUIRED/,
  );
});
