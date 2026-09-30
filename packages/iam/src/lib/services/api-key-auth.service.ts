import { Injectable } from '@nestjs/common';

import { AuthClock } from '../adapters/auth-clock';
import { apiKeyMatchesHash, readApiKeyPrefix } from '../adapters/api-key-codec';
import {
  accountSuspended,
  forbidden,
  unauthenticated,
} from '../domain/auth.errors';
import {
  isApiKeyScope,
  type ApiKeyPrincipal,
  type ApiKeyScope,
} from '../domain/api-key.types';
import { ApiKeyRepository } from '../repositories/api-key.repository';

@Injectable()
export class ApiKeyAuthService {
  constructor(
    private readonly apiKeys: ApiKeyRepository,
    private readonly clock: AuthClock,
  ) {}

  /**
   * Mọi lý do key không dùng được (sai định dạng, không tồn tại, bị thu hồi,
   * hết hạn, sai secret) đều trả chung `AUTH.UNAUTHENTICATED` để không thành
   * oracle dò key. Tenant bị đình chỉ trả 403 theo SRS (Suspend Tenant).
   */
  async authenticate(
    rawKey: string,
    requiredScopes: readonly ApiKeyScope[],
  ): Promise<ApiKeyPrincipal> {
    const keyPrefix = readApiKeyPrefix(rawKey);
    if (keyPrefix === null) throw unauthenticated();

    const now = this.clock.now();
    const stored = await this.apiKeys.findActiveByPrefix(keyPrefix, now);
    if (stored === null || !apiKeyMatchesHash(rawKey, stored.keyHash))
      throw unauthenticated();
    if (!stored.isTenantActive) throw accountSuspended();

    const scopes = stored.scopes.filter(isApiKeyScope);
    if (!requiredScopes.every((scope) => scopes.includes(scope)))
      throw forbidden();

    // Chỉ lần dùng hợp lệ mới tính là "dùng lần cuối" hiển thị cho SELLER_OWNER.
    await this.apiKeys.markUsed(stored.id, stored.tenantId, now);
    return { apiKeyId: stored.id, tenantId: stored.tenantId, scopes };
  }
}
