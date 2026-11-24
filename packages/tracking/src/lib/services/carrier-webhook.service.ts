import { createHash, randomUUID } from 'node:crypto';

import type { Prisma } from '@prisma/client';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { PrismaService } from '@orca/db';
import { ApplicationError } from '@orca/shared';

import {
  CarrierEventInvalidError,
  normalizeCarrierEvent,
  normalizeMockEvent,
  trackingEventDedupeKey,
  type NormalizedCarrierEvent,
} from '../domain/carrier-events';
import {
  verifyMockCallbackSignature,
  verifySharedTokenHash,
} from '../domain/webhook-auth';
import { CarrierWebhookSettingsService } from './carrier-webhook-settings.service';

const MAX_BODY_BYTES = 64 * 1024;

export interface CarrierWebhookRequest {
  readonly carrierCode: string;
  /** Header `X-Orca-Webhook-Token` (GHN custom header) or the `hash` query parameter (GHTK). */
  readonly token: string | undefined;
  readonly rawBody: Uint8Array | undefined;
  readonly contentType: string | undefined;
}

export interface SimulatorCallbackRequest {
  readonly timestamp: string | undefined;
  readonly signature: string | undefined;
  readonly rawBody: Uint8Array | undefined;
}

function failure(
  category: ConstructorParameters<typeof ApplicationError>[0]['category'],
  code: string,
  message: string,
): ApplicationError {
  return new ApplicationError({ category, code, message });
}

function parseBody(
  rawBody: Uint8Array,
  contentType: string | undefined,
): unknown {
  const text = Buffer.from(rawBody).toString('utf8');
  try {
    if (
      contentType?.toLowerCase().includes('application/x-www-form-urlencoded')
    )
      return Object.fromEntries(new URLSearchParams(text));
    return JSON.parse(text) as unknown;
  } catch {
    throw failure(
      'VALIDATION',
      'TRACKING.WEBHOOK_PAYLOAD_INVALID',
      'Invalid carrier callback.',
    );
  }
}

/**
 * Admission only: authenticate before parsing, normalise, and durably record one receipt per carrier event.
 * The carrier payload cannot create or change a shipment here; the worker applies it under its own scope.
 */
@Injectable()
export class CarrierWebhookService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly settings: CarrierWebhookSettingsService,
  ) {}

  async receive(request: CarrierWebhookRequest): Promise<{ accepted: true }> {
    const carrier = request.carrierCode.toUpperCase();
    if (carrier !== 'GHN' && carrier !== 'GHTK' && carrier !== 'VIETTEL_POST')
      throw failure(
        'NOT_FOUND',
        'TRACKING.CARRIER_UNSUPPORTED',
        'Unknown carrier callback.',
      );
    // Secret lives in platform configuration per carrier; never in the repository or logs.
    const authentication = await this.settings.authentication(carrier);
    if (!authentication.enabled || !authentication.tokenHash)
      throw failure(
        'DEPENDENCY_UNAVAILABLE',
        'TRACKING.WEBHOOK_NOT_CONFIGURED',
        'The carrier callback endpoint is not configured.',
      );
    const raw = request.rawBody;
    if (!raw || raw.length === 0 || raw.length > MAX_BODY_BYTES)
      throw failure(
        'VALIDATION',
        'TRACKING.WEBHOOK_PAYLOAD_INVALID',
        'Invalid carrier callback.',
      );
    let payload: unknown = undefined;
    if (carrier === 'VIETTEL_POST') {
      try {
        payload = parseBody(raw, request.contentType);
      } catch (error) {
        if (error instanceof ApplicationError) throw error;
        throw failure(
          'VALIDATION',
          'TRACKING.WEBHOOK_PAYLOAD_INVALID',
          'Invalid carrier callback.',
        );
      }
      const body =
        payload && typeof payload === 'object' && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)
          : undefined;
      const data = body?.['DATA'];
      const callbackToken =
        body?.['TOKEN'] ??
        (data && typeof data === 'object' && !Array.isArray(data)
          ? (data as Record<string, unknown>)['TOKEN']
          : undefined);
      if (
        typeof callbackToken !== 'string' ||
        !verifySharedTokenHash(authentication.tokenHash, callbackToken)
      )
        throw failure(
          'AUTHENTICATION',
          'TRACKING.WEBHOOK_UNAUTHENTICATED',
          'Invalid carrier callback credentials.',
        );
    } else if (
      !verifySharedTokenHash(authentication.tokenHash, request.token)
    ) {
      throw failure(
        'AUTHENTICATION',
        'TRACKING.WEBHOOK_UNAUTHENTICATED',
        'Invalid carrier callback credentials.',
      );
    }
    let event: NormalizedCarrierEvent | null;
    try {
      event = normalizeCarrierEvent(
        carrier,
        payload ?? parseBody(raw, request.contentType),
      );
    } catch (error) {
      if (error instanceof CarrierEventInvalidError)
        throw failure(
          'VALIDATION',
          'TRACKING.WEBHOOK_PAYLOAD_INVALID',
          'Invalid carrier callback.',
        );
      throw error;
    }
    // Non-status callbacks (e.g. GHN update_cod) are acknowledged so the carrier stops retrying.
    if (!event) return { accepted: true };
    await this.record(event);
    return { accepted: true };
  }

  /**
   * Mock 3PL simulator callbacks (dev/demo). Disabled in PRODUCTION and without MOCK_CALLBACK_SECRET;
   * once authenticated they follow the same durable receipt path as real carrier callbacks.
   */
  async receiveSimulator(
    request: SimulatorCallbackRequest,
    now: Date,
  ): Promise<{ accepted: true }> {
    const secret = this.config.get<string>('MOCK_CALLBACK_SECRET');
    if (
      this.config.get<string>('CARRIER_ENVIRONMENT') === 'PRODUCTION' ||
      !secret?.trim()
    )
      throw failure(
        'NOT_FOUND',
        'TRACKING.SIMULATOR_DISABLED',
        'Simulator callbacks are not enabled.',
      );
    const raw = request.rawBody;
    if (!raw || raw.length === 0 || raw.length > MAX_BODY_BYTES)
      throw failure(
        'VALIDATION',
        'TRACKING.WEBHOOK_PAYLOAD_INVALID',
        'Invalid carrier callback.',
      );
    if (
      !verifyMockCallbackSignature(
        secret,
        raw,
        request.timestamp,
        request.signature,
        now.getTime(),
      )
    )
      throw failure(
        'AUTHENTICATION',
        'TRACKING.WEBHOOK_UNAUTHENTICATED',
        'Invalid carrier callback credentials.',
      );
    let event: NormalizedCarrierEvent;
    try {
      event = normalizeMockEvent(parseBody(raw, 'application/json'));
    } catch (error) {
      if (error instanceof CarrierEventInvalidError)
        throw failure(
          'VALIDATION',
          'TRACKING.WEBHOOK_PAYLOAD_INVALID',
          'Invalid carrier callback.',
        );
      throw error;
    }
    await this.record(event);
    return { accepted: true };
  }

  private async record(event: NormalizedCarrierEvent): Promise<void> {
    const dedupeKey = trackingEventDedupeKey(event);
    const payloadHash = createHash('sha256')
      .update(
        JSON.stringify([
          event.carrierCode,
          event.trackingNumber,
          event.clientReference,
          event.rawCode,
          event.eventTime.toISOString(),
          event.reason,
          ...(event.details ? [event.details] : []),
        ]),
      )
      .digest('hex');
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.actor_scope','CARRIER_WEBHOOK',true),set_config('app.orca_action','carrier_webhook.create',true),
        set_config('app.carrier_code',${event.carrierCode},true),set_config('app.carrier_event_ref',${dedupeKey},true),
        set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true),
        set_config('app.system_job','',true),set_config('app.job_id','',true),set_config('app.warehouse','',true),
        set_config('app.is_platform_admin','false',true),set_config('app.is_worker','false',true)`;
      await tx.carrierWebhookReceipt.createMany({
        data: [
          {
            id: randomUUID(),
            carrierCode: event.carrierCode,
            dedupeKey,
            trackingNumber: event.trackingNumber,
            clientReference: event.clientReference,
            rawCode: event.rawCode,
            eventTime: event.eventTime,
            mappingKind: event.mapping.kind,
            mappedStatus:
              event.mapping.kind === 'STATUS' ? event.mapping.status : null,
            reason: event.reason,
            payloadHash,
            // Every nested detail is bounded and allowlisted by the provider parser.
            normalizedDetails: (event.details ??
              {}) as unknown as Prisma.InputJsonObject,
          },
        ],
        // Carrier retries and duplicates collapse onto the unique (carrier, dedupe key).
        skipDuplicates: true,
      });
    });
  }
}
