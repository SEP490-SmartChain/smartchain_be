import type {
  ApiKeyListFilter,
  ApiKeyPage,
  ApiKeySummary,
  CreateApiKeyCommand,
  RevokeApiKeyCommand,
  RevokeApiKeyResult,
  StoredApiKey,
} from '../domain/api-key.types';

export abstract class ApiKeyRepository {
  /**
   * Tìm key còn hiệu lực (ACTIVE, chưa thu hồi/xoá, chưa hết hạn tại `now`)
   * theo prefix công khai. Đây là lần đọc trước xác thực, nên chưa có tenant.
   */
  abstract findActiveByPrefix(
    keyPrefix: string,
    now: Date,
  ): Promise<StoredApiKey | null>;

  /** Lưu key (chỉ prefix + hash) và outbox audit trong cùng transaction. */
  abstract create(command: CreateApiKeyCommand): Promise<ApiKeySummary>;

  abstract list(
    tenantId: string,
    filter: ApiKeyListFilter,
    now: Date,
  ): Promise<ApiKeyPage>;

  /** Chỉ key đang ACTIVE mới chuyển được sang REVOKED; ghi outbox cùng transaction. */
  abstract revoke(command: RevokeApiKeyCommand): Promise<RevokeApiKeyResult>;

  /** Cập nhật `last_used_at` tối đa một lần mỗi `API_KEY_LAST_USED_RESOLUTION_MS`. */
  abstract markUsed(id: string, tenantId: string, now: Date): Promise<void>;
}
