export abstract class TokenBlacklist {
  abstract add(token: string, ttlSeconds: number): Promise<void>;
  abstract has(token: string): Promise<boolean>;
  abstract isTenantBlacklisted(tenantId: string): Promise<boolean>;
}
