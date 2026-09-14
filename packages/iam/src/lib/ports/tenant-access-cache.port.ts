export abstract class TenantAccessCachePort {
  /**
   * Immediately blocks tenant API ingest by flagging tenant status in Redis,
   * setting the auth blacklist flag, and invalidating related cache keys.
   * Retries up to 3 times on transient Redis errors.
   */
  abstract blockTenantIngest(tenantId: string): Promise<void>;

  /**
   * Unblocks tenant API ingest upon restoration.
   * Retries up to 3 times on transient Redis errors.
   */
  abstract unblockTenantIngest(tenantId: string): Promise<void>;

  /**
   * Retrieves realtime order & API call counters from Redis pipeline with fallback values.
   */
  abstract getRealtimeQuota(
    tenantId: string,
    period: string,
    fallbackOrders: number,
    fallbackApiCalls: number,
  ): Promise<{ ordersUsed: number; apiCallsUsed: number }>;

  /**
   * Batch retrieves realtime order & API call counters for a list of tenants.
   */
  abstract batchGetRealtimeQuotas(
    tenantIds: string[],
    period: string,
    fallbackMap: Map<string, { orderCount: number; apiCallCount: number }>,
  ): Promise<Map<string, { ordersUsed: number; apiCallsUsed: number }>>;
}
