import { randomBytes, createHmac } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { WebhookEndpoint } from '@prisma/client';

import { ApplicationError } from '@smartchain/shared';

import type {
  CreateWebhookEndpointDto,
  UpdateWebhookEndpointDto,
  WebhookEndpointResponseDto,
  WebhookTestResponseDto,
} from '../dto/webhook-endpoint.dto';
import { WebhookEndpointRepository } from '../repositories/webhook-endpoint.repository';

/**
 * Service for managing webhook endpoints
 * Handles CRUD operations, URL validation, secret generation, and test pings
 */
@Injectable()
export class WebhookEndpointService {
  private readonly logger = new Logger(WebhookEndpointService.name);

  // Private IP ranges to block (SSRF prevention)
  private readonly BLOCKED_IP_PATTERNS = [
    /^127\./,
    /^10\./,
    /^172\.(1[6-9]|2[0-9]|3[01])\./,
    /^192\.168\./,
    /^169\.254\./,
    /^0\.0\.0\.0$/,
    /^::1$/,
    /^::$/,
    /^0:0:0:0:0:0:0:1$/,
    /^fc00:/i,
    /^fe80:/i,
    /^localhost$/i,
    /^metadata\.google\.internal$/i, // GCP metadata endpoint
    /^169\.254\.169\.254$/, // AWS/Azure metadata endpoint
  ];

  constructor(private readonly repository: WebhookEndpointRepository) {}

  /**
   * Create a new webhook endpoint
   *
   * TODO: [SECURITY] Implement AES-256-GCM encryption at-rest for secret field
   * - As per SRS Table 16 (IAM module) and docs/db.md line 196
   * - Secret should be encrypted before saving to database
   * - Encryption key should be loaded from environment variable
   * - Pattern reference: tenant_carrier_credentials table implementation
   * - Related: BR-22 (secret masking), Task: Create separate security enhancement ticket
   */
  async create(
    tenantId: string,
    dto: CreateWebhookEndpointDto,
  ): Promise<WebhookEndpointResponseDto> {
    // Validate URL for SSRF prevention
    this.validateUrl(dto.url);

    // Generate secret if not provided
    const secret = dto.secret || this.generateSecret();

    // TODO: Encrypt secret with AES-256-GCM before storing
    const webhook = await this.repository.create(tenantId, {
      url: dto.url,
      secret,
      eventTypes: dto.eventTypes,
      isActive: dto.isActive ?? true,
    });

    // TODO: [AUDIT LOG] Record webhook creation event (BR-20 compliance)
    // - Log user ID, tenant ID, webhook URL, event types
    // - Integrate with @smartchain/platform audit log service
    // - Pattern reference: other IAM operations (API key creation, role changes)

    this.logger.log(
      `Webhook endpoint created: ${webhook.id} for tenant: ${tenantId}`,
    );

    return this.toResponseDto(webhook);
  }

  /**
   * Get all webhook endpoints for a tenant
   */
  async findAll(
    tenantId: string,
    includeInactive = false,
  ): Promise<WebhookEndpointResponseDto[]> {
    const webhooks = await this.repository.findAll(tenantId, includeInactive);
    return webhooks.map((webhook) => this.toResponseDto(webhook));
  }

  /**
   * Get a specific webhook endpoint by ID
   */
  async findById(
    tenantId: string,
    id: string,
  ): Promise<WebhookEndpointResponseDto> {
    const webhook = await this.repository.findById(tenantId, id);

    if (!webhook) {
      throw new ApplicationError({
        category: 'NOT_FOUND',
        code: 'WEBHOOK.NOT_FOUND',
        message: 'Webhook endpoint not found',
        messageKey: 'webhook.notFound',
      });
    }

    return this.toResponseDto(webhook);
  }

  /**
   * Update an existing webhook endpoint
   *
   * TODO: [AUDIT LOG] Record webhook update event (BR-20 compliance)
   * - Log old values and new values for all changed fields
   * - Include user ID, tenant ID, webhook ID
   */
  async update(
    tenantId: string,
    id: string,
    dto: UpdateWebhookEndpointDto,
  ): Promise<WebhookEndpointResponseDto> {
    // Validate URL if provided
    if (dto.url) {
      this.validateUrl(dto.url);
    }

    // TODO: If secret is being rotated, encrypt new secret with AES-256-GCM
    const webhook = await this.repository.update(tenantId, id, {
      ...(dto.url !== undefined && { url: dto.url }),
      ...(dto.secret !== undefined && { secret: dto.secret }),
      ...(dto.eventTypes !== undefined && { eventTypes: dto.eventTypes }),
      ...(dto.isActive !== undefined && { isActive: dto.isActive }),
    });

    if (!webhook) {
      throw new ApplicationError({
        category: 'NOT_FOUND',
        code: 'WEBHOOK.NOT_FOUND',
        message: 'Webhook endpoint not found',
        messageKey: 'webhook.notFound',
      });
    }

    this.logger.log(
      `Webhook endpoint updated: ${webhook.id} for tenant: ${tenantId}`,
    );

    return this.toResponseDto(webhook);
  }

  /**
   * Delete a webhook endpoint (soft delete)
   *
   * TODO: [AUDIT LOG] Record webhook deletion event (BR-20 compliance)
   */
  async delete(tenantId: string, id: string): Promise<void> {
    const deleted = await this.repository.delete(tenantId, id);

    if (!deleted) {
      throw new ApplicationError({
        category: 'NOT_FOUND',
        code: 'WEBHOOK.NOT_FOUND',
        message: 'Webhook endpoint not found',
        messageKey: 'webhook.notFound',
      });
    }

    this.logger.log(`Webhook endpoint deleted: ${id} for tenant: ${tenantId}`);
  }

  /**
   * Test webhook endpoint by sending a test ping
   */
  async testPing(
    tenantId: string,
    id: string,
  ): Promise<WebhookTestResponseDto> {
    const webhook = await this.repository.findById(tenantId, id);

    if (!webhook) {
      throw new ApplicationError({
        category: 'NOT_FOUND',
        code: 'WEBHOOK.NOT_FOUND',
        message: 'Webhook endpoint not found',
        messageKey: 'webhook.notFound',
      });
    }

    const testPayload = {
      type: 'webhook.test',
      timestamp: new Date().toISOString(),
      tenantId,
      data: {
        message: 'This is a test ping from SmartChain',
      },
    };

    const startTime = Date.now();

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000); // 10 second timeout

      const response = await fetch(webhook.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'SmartChain-Webhook/1.0',
          'X-Webhook-Signature': this.generateSignature(
            testPayload,
            webhook.secret,
          ),
        },
        body: JSON.stringify(testPayload),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      const responseTimeMs = Date.now() - startTime;

      if (response.ok) {
        this.logger.log(
          `Webhook test successful: ${webhook.id}, status: ${response.status}, time: ${responseTimeMs}ms`,
        );
        return {
          success: true,
          statusCode: response.status,
          responseTimeMs,
          message: 'Webhook endpoint responded successfully',
        };
      } else {
        this.logger.warn(
          `Webhook test failed: ${webhook.id}, status: ${response.status}`,
        );
        return {
          success: false,
          statusCode: response.status,
          responseTimeMs,
          error: `Endpoint returned HTTP ${response.status}`,
          message: 'Webhook endpoint returned an error status',
        };
      }
    } catch (error) {
      const responseTimeMs = Date.now() - startTime;
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error';

      this.logger.error(
        `Webhook test error: ${webhook.id}, error: ${errorMessage}`,
      );

      return {
        success: false,
        responseTimeMs,
        error: errorMessage,
        message: 'Failed to connect to webhook endpoint',
      };
    }
  }

  /**
   * Generate a secure webhook secret with whsec_ prefix
   */
  generateSecret(): string {
    const randomPart = randomBytes(32).toString('base64url');
    return `whsec_${randomPart}`;
  }

  /**
   * Validate webhook URL to prevent SSRF attacks
   * @throws ApplicationError if URL is invalid or points to private network
   */
  private validateUrl(url: string): void {
    try {
      const parsed = new URL(url);

      // Must be HTTPS
      if (parsed.protocol !== 'https:') {
        throw new ApplicationError({
          category: 'VALIDATION',
          code: 'WEBHOOK.HTTPS_REQUIRED',
          message: 'Webhook URL must use HTTPS protocol',
          messageKey: 'webhook.httpsRequired',
        });
      }

      // Check hostname against blocked patterns
      const hostname = parsed.hostname.toLowerCase();
      for (const pattern of this.BLOCKED_IP_PATTERNS) {
        if (pattern.test(hostname)) {
          throw new ApplicationError({
            category: 'VALIDATION',
            code: 'WEBHOOK.PRIVATE_ADDRESS',
            message: 'Webhook URL cannot point to private or local addresses',
            messageKey: 'webhook.privateAddress',
          });
        }
      }
    } catch (error) {
      if (error instanceof ApplicationError) {
        throw error;
      }

      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'WEBHOOK.INVALID_URL',
        message: 'Invalid webhook URL format',
        messageKey: 'webhook.invalidUrl',
      });
    }
  }

  /**
   * Mask secret key for safe display (show only last 4 characters)
   */
  private maskSecret(secret: string): string {
    if (secret.length <= 4) {
      return '****';
    }

    const last4 = secret.slice(-4);
    const prefix = secret.startsWith('whsec_') ? 'whsec_' : '';
    const maskedLength = secret.length - prefix.length - 4;

    return `${prefix}${'*'.repeat(maskedLength)}${last4}`;
  }

  /**
   * Generate HMAC-SHA256 signature for webhook payload
   *
   * TODO: [PRODUCTION WARNING] Canonical JSON serialization needed for production (BUC-78 Task 5-10)
   *
   * Current implementation uses JSON.stringify() which doesn't guarantee stable key ordering.
   * This works for Test Ping (no verification required) but will cause signature mismatch
   * in production when ERP systems verify the signature.
   *
   * For production webhook delivery:
   * 1. Sort object keys recursively before stringification
   * 2. Use a canonical JSON library (e.g., fast-json-stable-stringify)
   * 3. Or switch to signing the raw request body instead of the parsed object
   *
   * Reference: https://github.com/epoberezkin/fast-json-stable-stringify
   */
  private generateSignature(payload: unknown, secret: string): string {
    const hmac = createHmac('sha256', secret);
    // WARNING: Non-canonical serialization - see TODO above
    hmac.update(JSON.stringify(payload));
    return `sha256=${hmac.digest('hex')}`;
  }

  /**
   * Convert WebhookEndpoint entity to response DTO
   */
  private toResponseDto(webhook: WebhookEndpoint): WebhookEndpointResponseDto {
    return {
      id: webhook.id,
      tenantId: webhook.tenantId,
      url: webhook.url,
      maskedSecret: this.maskSecret(webhook.secret),
      hasSecret: webhook.secret.length > 0,
      eventTypes: webhook.eventTypes,
      isActive: webhook.isActive,
      createdAt: webhook.createdAt,
      updatedAt: webhook.updatedAt,
    };
  }
}
