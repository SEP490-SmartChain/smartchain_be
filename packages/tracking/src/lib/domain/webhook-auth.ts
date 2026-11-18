import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * So sánh token tĩnh (GHN custom header, GHTK `hash` query) theo thời gian hằng số.
 * Tài liệu GHN/GHTK không mô tả chữ ký, nên chỉ có thể xác thực bằng secret chia sẻ do ORCA cấu hình.
 */
export function verifySharedToken(
  expected: string | undefined,
  provided: string | undefined,
): boolean {
  if (!expected || !provided) return false;
  return timingSafeEqual(digest(expected), digest(provided));
}

/** Compare a persisted SHA-256 token verifier without storing a recoverable secret. */
export function verifySharedTokenHash(
  expectedHash: string | null,
  provided: string | undefined,
): boolean {
  if (
    !expectedHash ||
    !/^[a-f0-9]{64}$/.test(expectedHash) ||
    typeof provided !== 'string' ||
    !provided ||
    provided.length > 1024
  )
    return false;
  return timingSafeEqual(Buffer.from(expectedHash, 'hex'), digest(provided));
}

/** Xác thực `X-Signature: sha256=<hex>` trên raw body (Mock 3PL và hãng có hỗ trợ ký). */
export function verifyHmacSha256(
  secret: string | undefined,
  rawBody: Uint8Array | undefined,
  header: string | undefined,
): boolean {
  if (!secret || !rawBody || rawBody.length === 0 || !header) return false;
  const match = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  const hex = match?.[1];
  if (!hex) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  const received = Buffer.from(hex, 'hex');
  return (
    received.length === expected.length && timingSafeEqual(received, expected)
  );
}

/** Allowed clock difference for signed simulator callbacks (replay window). */
export const MOCK_CALLBACK_MAX_SKEW_SECONDS = 300;

/**
 * Mock 3PL callback: `x-mock-signature` = hex HMAC-SHA256 of `<x-mock-timestamp>.<raw body>`,
 * timestamp in Unix seconds within the replay window.
 */
export function verifyMockCallbackSignature(
  secret: string | undefined,
  rawBody: Uint8Array | undefined,
  timestamp: string | undefined,
  signature: string | undefined,
  nowMs: number,
): boolean {
  if (!secret || !rawBody || rawBody.length === 0 || !timestamp || !signature)
    return false;
  if (!/^\d{1,12}$/.test(timestamp) || !/^[0-9a-f]{64}$/i.test(signature))
    return false;
  if (
    Math.abs(nowMs / 1000 - Number(timestamp)) > MOCK_CALLBACK_MAX_SKEW_SECONDS
  )
    return false;
  const expected = createHmac('sha256', secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest();
  const received = Buffer.from(signature, 'hex');
  return (
    received.length === expected.length && timingSafeEqual(received, expected)
  );
}
