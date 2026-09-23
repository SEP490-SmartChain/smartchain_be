import type { StoredApiKey } from '../domain/api-key.types';

export abstract class ApiKeyRepository {
  /**
   * Tìm key còn hiệu lực (ACTIVE, chưa thu hồi/xoá, chưa hết hạn tại `now`)
   * theo prefix công khai. Đây là lần đọc trước xác thực, nên chưa có tenant.
   */
  abstract findActiveByPrefix(
    keyPrefix: string,
    now: Date,
  ): Promise<StoredApiKey | null>;
}
