import type { WebhookEndpoint, WebhookEndpointStatus } from '@prisma/client';

/**
 * Abstract repository interface for WebhookEndpoint operations
 * All operations respect Row-Level Security (RLS) by tenant isolation
 */
export abstract class WebhookEndpointRepository {
  /**
   * Create a new webhook endpoint for a tenant
   * @param tenantId - The tenant ID (enforces RLS)
   * @param data - Webhook endpoint creation data
   * @returns Created webhook endpoint
   */
  abstract create(
    tenantId: string,
    data: {
      url: string;
      secret: string;
      eventTypes: string[];
      isActive: boolean;
    },
  ): Promise<WebhookEndpoint>;

  /**
   * Find all webhook endpoints for a tenant
   * @param tenantId - The tenant ID (enforces RLS)
   * @param includeInactive - Whether to include inactive endpoints
   * @returns Array of webhook endpoints
   */
  abstract findAll(
    tenantId: string,
    includeInactive?: boolean,
  ): Promise<WebhookEndpoint[]>;

  /**
   * Find a specific webhook endpoint by ID
   * @param tenantId - The tenant ID (enforces RLS)
   * @param id - Webhook endpoint ID
   * @returns Webhook endpoint or null if not found
   */
  abstract findById(
    tenantId: string,
    id: string,
  ): Promise<WebhookEndpoint | null>;

  /**
   * Update an existing webhook endpoint
   * @param tenantId - The tenant ID (enforces RLS)
   * @param id - Webhook endpoint ID
   * @param data - Partial update data
   * @returns Updated webhook endpoint or null if not found
   */
  abstract update(
    tenantId: string,
    id: string,
    data: {
      url?: string;
      secret?: string;
      eventTypes?: string[];
      isActive?: boolean;
      status?: WebhookEndpointStatus;
      lastPingAt?: Date | null;
      lastPingMessage?: string | null;
    },
  ): Promise<WebhookEndpoint | null>;

  /**
   * Soft delete a webhook endpoint
   * @param tenantId - The tenant ID (enforces RLS)
   * @param id - Webhook endpoint ID
   * @returns True if deleted, false if not found
   */
  abstract delete(tenantId: string, id: string): Promise<boolean>;

  /**
   * Count active webhook endpoints for a tenant
   * @param tenantId - The tenant ID (enforces RLS)
   * @returns Count of active endpoints
   */
  abstract countActive(tenantId: string): Promise<number>;
}
