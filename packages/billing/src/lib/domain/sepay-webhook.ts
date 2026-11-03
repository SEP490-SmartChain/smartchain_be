import { createHmac, timingSafeEqual } from 'node:crypto';

import type { ApplicationError } from '@orca/shared';

import { commercialError } from './commercial.errors';

/** SePay documents a 5-minute drift limit for `X-SePay-Timestamp`. */
export const SEPAY_TIMESTAMP_TOLERANCE_SECONDS = 300;

export interface SepayTransfer {
  /** SePay transaction id; the durable idempotency key. */
  readonly providerTransactionId: string;
  readonly direction: 'in' | 'out';
  readonly amountVnd: string;
  readonly accountNumber: string;
  readonly gateway: string | null;
  readonly code: string | null;
  readonly content: string;
  readonly referenceCode: string | null;
  readonly transactionDate: string;
}

function unauthenticated(): ApplicationError {
  return commercialError(
    'SEPAY_WEBHOOK_UNAUTHENTICATED',
    'Invalid payment callback signature.',
    'AUTHENTICATION',
  );
}

/**
 * HMAC-SHA256 over `{timestamp}.{rawBody}` with header `sha256=<hex>`, per SePay's webhook
 * authentication page. Raw bytes only: a re-serialised body breaks the signature.
 */
export function verifySepaySignature(input: {
  readonly secret: string;
  readonly rawBody: Uint8Array;
  readonly signature: string | undefined;
  readonly timestamp: string | undefined;
  readonly now: Date;
}): void {
  const match = /^sha256=([0-9a-f]{64})$/i.exec(input.signature?.trim() ?? '');
  const seconds = /^\d{1,12}$/.test(input.timestamp ?? '')
    ? Number(input.timestamp)
    : NaN;
  if (!match?.[1] || !Number.isSafeInteger(seconds)) throw unauthenticated();
  const expected = createHmac('sha256', input.secret)
    .update(`${seconds}.`)
    .update(input.rawBody)
    .digest();
  const received = Buffer.from(match[1], 'hex');
  if (
    received.length !== expected.length ||
    !timingSafeEqual(received, expected)
  )
    throw unauthenticated();
  // Checked after the signature so an unsigned probe learns nothing about the window.
  if (
    Math.abs(input.now.getTime() / 1000 - seconds) >
    SEPAY_TIMESTAMP_TOLERANCE_SECONDS
  )
    throw commercialError(
      'SEPAY_WEBHOOK_REPLAY_WINDOW',
      'The payment callback timestamp is outside the accepted window.',
      'AUTHENTICATION',
    );
}

function invalid(): ApplicationError {
  return commercialError(
    'SEPAY_WEBHOOK_PAYLOAD_INVALID',
    'Invalid payment callback.',
    'VALIDATION',
  );
}

function text(value: unknown, max: number): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length > max) throw invalid();
  return value;
}

export function parseSepayTransfer(rawBody: Uint8Array): SepayTransfer {
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(rawBody).toString('utf8'));
  } catch {
    throw invalid();
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid();
  const o = body as Record<string, unknown>;
  const id = o['id'];
  const amount = o['transferAmount'];
  const direction = o['transferType'];
  const accountNumber = text(o['accountNumber'], 50);
  const transactionDate = text(o['transactionDate'], 40);
  if (
    !(
      (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) ||
      (typeof id === 'string' && /^[0-9]{1,20}$/.test(id))
    ) ||
    (direction !== 'in' && direction !== 'out') ||
    typeof amount !== 'number' ||
    !Number.isSafeInteger(amount) ||
    amount <= 0 ||
    !accountNumber ||
    !transactionDate
  )
    throw invalid();
  return {
    providerTransactionId: String(id),
    direction,
    amountVnd: String(amount),
    accountNumber,
    gateway: text(o['gateway'], 100),
    code: text(o['code'], 100),
    content: text(o['content'], 500) ?? '',
    referenceCode: text(o['referenceCode'], 100),
    transactionDate,
  };
}
