import { Injectable } from '@nestjs/common';

import { AuthClock } from '../adapters/auth-clock';
import { issueApiKey } from '../adapters/api-key-codec';
import { forbidden, requireTenantId } from '../domain/auth.errors';
import type { AuthPrincipal } from '../domain/auth.types';
import { apiKeyAlreadyRevoked, apiKeyNotFound } from '../domain/api-key.errors';
import type {
  ApiKeyExpiryDays,
  ApiKeyListFilter,
  ApiKeyPage,
  ApiKeyScope,
  ApiKeySummary,
  IssuedApiKeyResult,
} from '../domain/api-key.types';
import { ApiKeyRepository } from '../repositories/api-key.repository';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface IssueApiKeyInput {
  readonly name: string;
  readonly scopes: readonly ApiKeyScope[];
  readonly expiresInDays?: ApiKeyExpiryDays;
}

/**
 * SELLER_OWNER quản lý API key cho Sales Channel System (SS-473 / D8 v3). Key đầy đủ
 * chỉ tồn tại trong kết quả `issueKey`; storage chỉ nhận prefix và hash.
 */
@Injectable()
export class ApiKeyManagementService {
  constructor(
    private readonly apiKeys: ApiKeyRepository,
    private readonly clock: AuthClock,
  ) {}

  async issueKey(
    actor: AuthPrincipal,
    input: IssueApiKeyInput,
  ): Promise<IssuedApiKeyResult> {
    const tenantId = requireTenantId(actor.tenantId);
    const isNotificationKey = input.scopes.includes('notifications:deliver');
    if (
      isNotificationKey &&
      (input.scopes.length !== 1 ||
        actor.actorScope !== 'TENANT' ||
        !actor.roles.includes('SELLER_OWNER'))
    )
      throw forbidden();
    const now = this.clock.now();
    const issued = issueApiKey();
    const apiKey = await this.apiKeys.create({
      tenantId,
      actorUserId: actor.userId,
      ...(isNotificationKey ? { notificationOwnerUserId: actor.userId } : {}),
      name: input.name,
      keyPrefix: issued.keyPrefix,
      keyHash: issued.keyHash,
      scopes: input.scopes,
      expiresAt:
        input.expiresInDays === undefined
          ? null
          : new Date(now.getTime() + input.expiresInDays * MS_PER_DAY),
      now,
    });
    return { apiKey, rawKey: issued.rawKey };
  }

  listKeys(
    actor: AuthPrincipal,
    filter: ApiKeyListFilter,
  ): Promise<ApiKeyPage> {
    return this.apiKeys.list(
      requireTenantId(actor.tenantId),
      filter,
      this.clock.now(),
    );
  }

  async revokeKey(actor: AuthPrincipal, id: string): Promise<ApiKeySummary> {
    const result = await this.apiKeys.revoke({
      tenantId: requireTenantId(actor.tenantId),
      actorUserId: actor.userId,
      id,
      now: this.clock.now(),
    });
    switch (result.status) {
      case 'REVOKED':
        return result.apiKey;
      case 'NOT_FOUND':
        throw apiKeyNotFound(id);
      case 'ALREADY_REVOKED':
        throw apiKeyAlreadyRevoked(id);
      default: {
        const unreachable: never = result;
        throw new Error(
          `Unhandled API key revoke result: ${String(unreachable)}`,
        );
      }
    }
  }
}
