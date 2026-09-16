import { createHmac } from 'node:crypto';

/**
 * Signs the exact raw request body once. ERP verifiers must HMAC the same
 * bytes they receive, not a re-serialized object.
 */
export function signWebhookBody(
  rawBody: string,
  plaintextSecret: string,
): string {
  const digest = createHmac('sha256', plaintextSecret)
    .update(rawBody, 'utf8')
    .digest('hex');
  return `sha256=${digest}`;
}
