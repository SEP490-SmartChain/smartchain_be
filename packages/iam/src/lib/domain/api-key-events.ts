export const API_KEY_EVENT_VERSION = '1.0';
export const API_KEY_ISSUED_EVENT = 'tenant.api_key_issued';
export const API_KEY_REVOKED_EVENT = 'tenant.api_key_revoked';

/**
 * Outbox contract cho audit tạo/thu hồi API key. Không bao giờ chứa key đầy đủ
 * hay `key_hash`; `keyPrefix` là phần công khai đủ để nhận diện key.
 */
export interface ApiKeyIssuedEventV1 {
  readonly version: typeof API_KEY_EVENT_VERSION;
  readonly actorUserId: string;
  readonly apiKeyId: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly scopes: readonly string[];
  readonly expiresAt: string | null;
  readonly issuedAt: string;
}

export interface ApiKeyRevokedEventV1 {
  readonly version: typeof API_KEY_EVENT_VERSION;
  readonly actorUserId: string;
  readonly apiKeyId: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly revokedAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function hasKeyIdentity(payload: Record<string, unknown>): boolean {
  return (
    payload['version'] === API_KEY_EVENT_VERSION &&
    typeof payload['actorUserId'] === 'string' &&
    typeof payload['apiKeyId'] === 'string' &&
    typeof payload['name'] === 'string' &&
    typeof payload['keyPrefix'] === 'string'
  );
}

export function isApiKeyIssuedEventV1(
  value: unknown,
): value is ApiKeyIssuedEventV1 {
  if (!isRecord(value) || !hasKeyIdentity(value)) return false;
  const scopes = value['scopes'];
  const expiresAt = value['expiresAt'];
  return (
    Array.isArray(scopes) &&
    scopes.every((scope) => typeof scope === 'string') &&
    (expiresAt === null || isTimestamp(expiresAt)) &&
    isTimestamp(value['issuedAt'])
  );
}

export function isApiKeyRevokedEventV1(
  value: unknown,
): value is ApiKeyRevokedEventV1 {
  return (
    isRecord(value) && hasKeyIdentity(value) && isTimestamp(value['revokedAt'])
  );
}
