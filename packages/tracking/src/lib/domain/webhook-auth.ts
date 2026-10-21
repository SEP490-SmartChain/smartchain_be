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
