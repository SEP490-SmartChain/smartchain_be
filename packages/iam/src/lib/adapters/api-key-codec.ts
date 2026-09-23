import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Định dạng API key máy-với-máy cho Sales Channel System (ERP/POS/website):
 * `sck_<prefix 16 hex>_<secret 32 byte base64url>`.
 *
 * `prefix` không bí mật, được lưu nguyên văn ở `tenant_api_keys.key_prefix`
 * (unique) để tìm đúng một dòng; chỉ bản băm SHA-256 của **toàn bộ** key được
 * lưu ở `key_hash`. Secret có 256 bit entropy ngẫu nhiên nên một lần băm
 * SHA-256 là đủ — không như mật khẩu người dùng, không cần Argon2id.
 *
 * File này chỉ phụ thuộc `node:crypto` để `scripts/issue-api-key.ts` dùng lại
 * đúng một định dạng thay vì sao chép.
 */
const API_KEY_PATTERN = /^sck_([0-9a-f]{16})_[A-Za-z0-9_-]{43}$/;
const PREFIX_BYTES = 8;
const SECRET_BYTES = 32;

export interface IssuedApiKey {
  /** Chỉ hiển thị đúng một lần cho người tạo; không bao giờ được lưu. */
  readonly rawKey: string;
  readonly keyPrefix: string;
  readonly keyHash: string;
}

export function issueApiKey(): IssuedApiKey {
  const keyPrefix = randomBytes(PREFIX_BYTES).toString('hex');
  const secret = randomBytes(SECRET_BYTES).toString('base64url');
  const rawKey = `sck_${keyPrefix}_${secret}`;
  return { rawKey, keyPrefix, keyHash: hashApiKey(rawKey) };
}

export function hashApiKey(rawKey: string): string {
  return createHash('sha256').update(rawKey).digest('hex');
}

/** Trả `null` cho mọi giá trị sai định dạng để caller từ chối mà không truy vấn DB. */
export function readApiKeyPrefix(rawKey: string): string | null {
  return API_KEY_PATTERN.exec(rawKey)?.[1] ?? null;
}

export function apiKeyMatchesHash(rawKey: string, storedHash: string): boolean {
  const actual = Buffer.from(hashApiKey(rawKey), 'hex');
  const expected = Buffer.from(storedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
