import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { WebhookEndpoint } from '@prisma/client';

import { ApplicationError } from '@smartchain/shared';

import { StructuredAuditLogger } from '../audit/structured-audit.logger';
import type {
  CreateWebhookEndpointDto,
  UpdateWebhookEndpointDto,
  WebhookEndpointResponseDto,
  WebhookTestResponseDto,
} from '../dto/webhook-endpoint.dto';
import { WebhookEndpointRepository } from '../repositories/webhook-endpoint.repository';
import { signWebhookBody } from '../webhooks/webhook-hmac';
import {
  decryptSecret,
  encryptSecret,
  WEBHOOK_SECRET_HEADER,
} from '../webhooks/webhook-secret-crypto';
import {
  assertSafeWebhookUrl,
  isRedirectStatus,
} from '../webhooks/webhook-url-guard';

const WEBHOOK_TEST_TIMEOUT_MS = 5_000;
const WEBHOOK_ENTITY = 'webhook_endpoint';

@Injectable()
export class WebhookEndpointService {
  private readonly logger = new Logger(WebhookEndpointService.name);

  constructor(
    private readonly repository: WebhookEndpointRepository,
    private readonly audit: StructuredAuditLogger,
  ) {}

  async create(
    tenantId: string,
    dto: CreateWebhookEndpointDto,
    actorUserId?: string,
  ): Promise<WebhookEndpointResponseDto> {
    await assertSafeWebhookUrl(dto.url);

    const plaintextSecret = dto.secret || this.generateSecret();
    const webhook = await this.repository.create(tenantId, {
      url: dto.url,
      secret: encryptSecret(plaintextSecret),
      eventTypes: dto.eventTypes,
      isActive: dto.isActive ?? true,
    });

    this.audit.record({
      tenantId,
      userId: actorUserId,
      action: 'webhook.created',
      entityType: WEBHOOK_ENTITY,
      entityId: webhook.id,
      after: {
        url: webhook.url,
        eventTypes: webhook.eventTypes,
        isActive: webhook.isActive,
      },
    });

    this.logger.log(
      `Webhook endpoint created: ${webhook.id} for tenant: ${tenantId}`,
    );

    return this.toResponseDto(webhook, plaintextSecret);
  }

  async findAll(
    tenantId: string,
    includeInactive = false,
  ): Promise<WebhookEndpointResponseDto[]> {
    const webhooks = await this.repository.findAll(tenantId, includeInactive);
    return webhooks.map((webhook) => this.toResponseDto(webhook));
  }

  async findById(
    tenantId: string,
    id: string,
  ): Promise<WebhookEndpointResponseDto> {
    const webhook = await this.requireWebhook(tenantId, id);
    return this.toResponseDto(webhook);
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateWebhookEndpointDto,
    actorUserId?: string,
  ): Promise<WebhookEndpointResponseDto> {
    const existing = await this.requireWebhook(tenantId, id);

    if (dto.url) {
      await assertSafeWebhookUrl(dto.url);
    }

    const rotatedSecret = dto.secret;
    const urlChanged = dto.url !== undefined && dto.url !== existing.url;
    const webhook = await this.repository.update(tenantId, id, {
      ...(dto.url !== undefined && { url: dto.url }),
      ...(rotatedSecret !== undefined && {
        secret: encryptSecret(rotatedSecret),
      }),
      ...(dto.eventTypes !== undefined && { eventTypes: dto.eventTypes }),
      ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      ...(urlChanged && {
        status: 'UNVERIFIED',
        lastPingAt: null,
        lastPingMessage: null,
      }),
    });

    if (!webhook) {
      throw this.notFound();
    }

    this.audit.record({
      tenantId,
      userId: actorUserId,
      action: 'webhook.updated',
      entityType: WEBHOOK_ENTITY,
      entityId: webhook.id,
      before: {
        url: existing.url,
        eventTypes: existing.eventTypes,
        isActive: existing.isActive,
        secretRotated: false,
      },
      after: {
        url: webhook.url,
        eventTypes: webhook.eventTypes,
        isActive: webhook.isActive,
        secretRotated: rotatedSecret !== undefined,
      },
    });

    this.logger.log(
      `Webhook endpoint updated: ${webhook.id} for tenant: ${tenantId}`,
    );

    return this.toResponseDto(webhook, rotatedSecret);
  }

  async rotateSecret(
    tenantId: string,
    id: string,
    actorUserId?: string,
  ): Promise<WebhookEndpointResponseDto> {
    const existing = await this.requireWebhook(tenantId, id);
    const plaintextSecret = this.generateSecret();
    const webhook = await this.repository.update(tenantId, id, {
      secret: encryptSecret(plaintextSecret),
    });

    if (!webhook) {
      throw this.notFound();
    }

    this.audit.record({
      tenantId,
      userId: actorUserId,
      action: 'webhook.secret_rotated',
      entityType: WEBHOOK_ENTITY,
      entityId: webhook.id,
      before: { url: existing.url },
      after: { url: webhook.url, secretRotated: true },
    });

    return this.toResponseDto(webhook, plaintextSecret);
  }

  async delete(
    tenantId: string,
    id: string,
    actorUserId?: string,
  ): Promise<void> {
    const existing = await this.requireWebhook(tenantId, id);
    const deleted = await this.repository.delete(tenantId, id);

    if (!deleted) {
      throw this.notFound();
    }

    this.audit.record({
      tenantId,
      userId: actorUserId,
      action: 'webhook.deleted',
      entityType: WEBHOOK_ENTITY,
      entityId: id,
      before: {
        url: existing.url,
        eventTypes: existing.eventTypes,
        isActive: existing.isActive,
      },
    });

    this.logger.log(`Webhook endpoint deleted: ${id} for tenant: ${tenantId}`);
  }

  async testPing(
    tenantId: string,
    id: string,
  ): Promise<WebhookTestResponseDto> {
    const webhook = await this.requireWebhook(tenantId, id);
    await assertSafeWebhookUrl(webhook.url);

    const plaintextSecret = decryptSecret(webhook.secret);
    const testPayload = {
      type: 'webhook.test',
      timestamp: new Date().toISOString(),
      tenantId,
      data: {
        message: 'This is a test ping from SmartChain',
      },
    };
    const rawBody = JSON.stringify(testPayload);
    const startTime = Date.now();

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(
        () => controller.abort(),
        WEBHOOK_TEST_TIMEOUT_MS,
      );

      const response = await fetch(webhook.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'SmartChain-Webhook/1.0',
          [WEBHOOK_SECRET_HEADER]: signWebhookBody(rawBody, plaintextSecret),
        },
        body: rawBody,
        redirect: 'manual',
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      const responseTimeMs = Date.now() - startTime;

      if (
        isRedirectStatus(response.status) ||
        response.type === 'opaqueredirect'
      ) {
        const result: WebhookTestResponseDto = {
          success: false,
          statusCode: response.status,
          responseTimeMs,
          error: `Redirects are not allowed (HTTP ${response.status})`,
          message: 'Webhook endpoint returned a redirect',
        };
        await this.persistPing(tenantId, webhook.id, 'FAILED', result.message);
        return result;
      }

      if (response.ok) {
        const result: WebhookTestResponseDto = {
          success: true,
          statusCode: response.status,
          responseTimeMs,
          message: 'Webhook endpoint responded successfully',
        };
        await this.persistPing(tenantId, webhook.id, 'HEALTHY', result.message);
        this.logger.log(
          `Webhook test successful: ${webhook.id}, status: ${response.status}, time: ${responseTimeMs}ms`,
        );
        return result;
      }

      const result: WebhookTestResponseDto = {
        success: false,
        statusCode: response.status,
        responseTimeMs,
        error: `Endpoint returned HTTP ${response.status}`,
        message: 'Webhook endpoint returned an error status',
      };
      await this.persistPing(tenantId, webhook.id, 'FAILED', result.message);
      this.logger.warn(
        `Webhook test failed: ${webhook.id}, status: ${response.status}`,
      );
      return result;
    } catch (error) {
      const responseTimeMs = Date.now() - startTime;
      const rawErrorMessage =
        error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Webhook test error: ${webhook.id}, error: ${rawErrorMessage}`,
      );

      const isTimeout =
        (error instanceof Error && error.name === 'AbortError') ||
        rawErrorMessage.toLowerCase().includes('abort');

      const sanitizedError = isTimeout
        ? 'Request timed out after 5 seconds'
        : 'Failed to establish connection to the webhook endpoint';

      const result: WebhookTestResponseDto = {
        success: false,
        responseTimeMs,
        error: sanitizedError,
        message: 'Failed to connect to webhook endpoint',
      };
      await this.persistPing(tenantId, webhook.id, 'FAILED', result.message);
      return result;
    }
  }

  generateSecret(): string {
    const randomPart = randomBytes(32).toString('base64url');
    return `whsec_${randomPart}`;
  }

  private async persistPing(
    tenantId: string,
    id: string,
    status: 'HEALTHY' | 'FAILED',
    lastPingMessage: string,
  ): Promise<void> {
    await this.repository.update(tenantId, id, {
      status,
      lastPingAt: new Date(),
      lastPingMessage,
    });
  }

  private async requireWebhook(
    tenantId: string,
    id: string,
  ): Promise<WebhookEndpoint> {
    const webhook = await this.repository.findById(tenantId, id);
    if (!webhook) {
      throw this.notFound();
    }
    return webhook;
  }

  private notFound(): ApplicationError {
    return new ApplicationError({
      category: 'NOT_FOUND',
      code: 'WEBHOOK.NOT_FOUND',
      message: 'Webhook endpoint not found',
      messageKey: 'webhook.notFound',
    });
  }

  private maskSecret(plaintext: string): string {
    if (plaintext.length <= 4) {
      return '****';
    }

    const last4 = plaintext.slice(-4);
    const prefix = plaintext.startsWith('whsec_') ? 'whsec_' : '';
    const maskedLength = plaintext.length - prefix.length - 4;

    return `${prefix}${'*'.repeat(Math.max(maskedLength, 4))}${last4}`;
  }

  private toResponseDto(
    webhook: WebhookEndpoint,
    plaintextSecret?: string,
  ): WebhookEndpointResponseDto {
    const revealed = plaintextSecret ?? this.safeDecrypt(webhook.secret);
    const dto: WebhookEndpointResponseDto = {
      id: webhook.id,
      tenantId: webhook.tenantId,
      url: webhook.url,
      maskedSecret: this.maskSecret(revealed || '****'),
      hasSecret: webhook.secret.length > 0,
      eventTypes: webhook.eventTypes,
      isActive: webhook.isActive,
      status: webhook.status,
      lastPingAt: webhook.lastPingAt,
      lastPingMessage: webhook.lastPingMessage,
      createdAt: webhook.createdAt,
      updatedAt: webhook.updatedAt,
    };

    if (plaintextSecret) {
      dto.secret = plaintextSecret;
    }

    return dto;
  }

  private safeDecrypt(stored: string): string {
    try {
      return decryptSecret(stored);
    } catch {
      return '';
    }
  }
}
