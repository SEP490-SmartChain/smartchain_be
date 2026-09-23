/**
 * Quyền của API key máy-với-máy (`tenant_api_keys.scopes`). Chỉ khai báo scope
 * đã có endpoint dùng; scope lạ lưu trong DB bị bỏ qua khi xác thực.
 */
export const API_KEY_SCOPES = ['catalog:write'] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export function isApiKeyScope(value: string): value is ApiKeyScope {
  return API_KEY_SCOPES.some((scope) => scope === value);
}

/** Danh tính của hệ thống ngoài đã xác thực bằng API key; tenant lấy từ key. */
export interface ApiKeyPrincipal {
  readonly apiKeyId: string;
  readonly tenantId: string;
  readonly scopes: readonly ApiKeyScope[];
}

export interface StoredApiKey {
  readonly id: string;
  readonly tenantId: string;
  readonly keyHash: string;
  readonly scopes: readonly string[];
  readonly isTenantActive: boolean;
}
