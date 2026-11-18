/**
 * Quyền của API key máy-với-máy (`tenant_api_keys.scopes`). Chỉ khai báo scope
 * đã có endpoint dùng; scope lạ lưu trong DB bị bỏ qua khi xác thực.
 */
export const API_KEY_SCOPES = [
  'catalog:write',
  'orders:write',
  'notifications:deliver',
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export function isApiKeyScope(value: string): value is ApiKeyScope {
  return API_KEY_SCOPES.some((scope) => scope === value);
}

/** Danh tính của hệ thống ngoài đã xác thực bằng API key; tenant lấy từ key. */
export interface ApiKeyPrincipal {
  readonly apiKeyId: string;
  readonly tenantId: string;
  readonly scopes: readonly ApiKeyScope[];
  readonly notificationOwnerUserId?: string;
}

export interface StoredApiKey {
  readonly id: string;
  readonly tenantId: string;
  readonly keyHash: string;
  readonly scopes: readonly string[];
  readonly isTenantActive: boolean;
  readonly isTenantPresent?: boolean;
  readonly notificationOwnerUserId?: string | null;
}

/** Thời hạn Tenant Admin được chọn khi tạo key; bỏ trống = không hết hạn. */
export const API_KEY_EXPIRY_DAYS = [30, 90, 365] as const;
export type ApiKeyExpiryDays = (typeof API_KEY_EXPIRY_DAYS)[number];

/**
 * `last_used_at` chỉ cần độ phân giải theo phút để phát hiện key bỏ hoang;
 * ghi mỗi request sẽ khoá dòng liên tục khi ERP gọi song song.
 */
export const API_KEY_LAST_USED_RESOLUTION_MS = 60_000;

/** `EXPIRED` là trạng thái suy ra, DB chỉ lưu `ACTIVE`/`REVOKED`. */
export type ApiKeyStatus = 'ACTIVE' | 'REVOKED' | 'EXPIRED';

export interface ApiKeySummary {
  readonly id: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly scopes: readonly ApiKeyScope[];
  readonly status: ApiKeyStatus;
  readonly createdAt: Date;
  readonly expiresAt: Date | null;
  readonly lastUsedAt: Date | null;
  readonly revokedAt: Date | null;
}

export interface ApiKeyPage {
  readonly items: readonly ApiKeySummary[];
  readonly pagination: {
    readonly limit: number;
    readonly hasNext: boolean;
    readonly nextCursor: string | null;
  };
}

export interface ApiKeyListFilter {
  readonly limit: number;
  readonly cursor?: string;
}

export interface IssuedApiKeyResult {
  readonly apiKey: ApiKeySummary;
  /** Key đầy đủ, chỉ trả về đúng một lần khi tạo. */
  readonly rawKey: string;
}

export interface CreateApiKeyCommand {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly notificationOwnerUserId?: string;
  readonly name: string;
  readonly keyPrefix: string;
  readonly keyHash: string;
  readonly scopes: readonly ApiKeyScope[];
  readonly expiresAt: Date | null;
  readonly now: Date;
}

export interface RevokeApiKeyCommand {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly id: string;
  readonly now: Date;
}

export type RevokeApiKeyResult =
  | { readonly status: 'REVOKED'; readonly apiKey: ApiKeySummary }
  | { readonly status: 'NOT_FOUND' }
  | { readonly status: 'ALREADY_REVOKED' };

export function resolveApiKeyStatus(
  key: {
    readonly status: 'ACTIVE' | 'REVOKED';
    readonly expiresAt: Date | null;
  },
  now: Date,
): ApiKeyStatus {
  if (key.status === 'REVOKED') return 'REVOKED';
  return key.expiresAt !== null && key.expiresAt.getTime() <= now.getTime()
    ? 'EXPIRED'
    : 'ACTIVE';
}
