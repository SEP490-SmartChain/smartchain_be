export interface ProductSyncRateLimitDecision {
  readonly isAllowed: boolean;
  readonly retryAfterSeconds: number;
}

/**
 * Hạn mức gọi API sync SKU của một tenant, dùng chung cho mọi API key của tenant
 * đó để tạo thêm key không vượt được hạn mức.
 */
export abstract class ProductSyncRateLimiter {
  abstract consume(tenantId: string): Promise<ProductSyncRateLimitDecision>;
}
