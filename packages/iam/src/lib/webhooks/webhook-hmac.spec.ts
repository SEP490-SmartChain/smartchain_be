import { createHmac } from 'node:crypto';

import { signWebhookBody } from './webhook-hmac';

describe('signWebhookBody', () => {
  const secret = 'whsec_test_signing_key_0123456789abcdef';

  it('signs the raw string body once with HMAC-SHA256', () => {
    const rawBody = '{"type":"webhook.test","a":1,"b":2}';
    const expected = `sha256=${createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
    expect(signWebhookBody(rawBody, secret)).toBe(expected);
  });

  it('does not re-serialize objects, so key order in the raw string is preserved', () => {
    const bodyA = '{"z":1,"a":2}';
    const bodyB = '{"a":2,"z":1}';
    expect(signWebhookBody(bodyA, secret)).not.toBe(
      signWebhookBody(bodyB, secret),
    );
  });
});
