import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { PrismaService } from '@orca/db';
import { RealtimeEventBusPort } from '@orca/shared';

import { commercialError } from '../domain/commercial.errors';
import { canonicalJson, sha256 } from '../domain/commercial.rules';
import { SignNowPort } from '../ports/signnow.port';

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw commercialError(
      'SIGNNOW_WEBHOOK_PAYLOAD_INVALID',
      'Invalid signing callback.',
      'VALIDATION',
    );
  return value as Record<string, unknown>;
}

const SUPPORTED_EVENTS = new Set([
  'document.complete',
  'user.document.complete',
  'document.fieldinvite.signed',
  'user.document.fieldinvite.signed',
  'document.fieldinvite.decline',
  'user.document.fieldinvite.decline',
]);

/** Admission records only a provider document hint. No callback status or redirect can accept a contract or post funds. */
@Injectable()
export class SignNowWebhookService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly signNow: SignNowPort,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  async receive(
    rawBody: Uint8Array | undefined,
    signature: string | undefined,
  ): Promise<{ accepted: boolean }> {
    const secret = this.config.get<string>('SIGNNOW_WEBHOOK_SECRET');
    if (!secret?.trim())
      throw commercialError(
        'SIGNNOW_WEBHOOK_NOT_CONFIGURED',
        'The signing callback endpoint is not configured.',
        'DEPENDENCY_UNAVAILABLE',
      );
    if (
      !rawBody ||
      rawBody.length === 0 ||
      rawBody.length > 100 * 1024 ||
      !signature ||
      !/^[A-Za-z0-9+/]{43}=$/.test(signature)
    )
      throw commercialError(
        'SIGNNOW_WEBHOOK_UNAUTHENTICATED',
        'Invalid signing callback signature.',
        'AUTHENTICATION',
      );
    const received = Buffer.from(signature, 'base64');
    const expected = createHmac('sha256', secret).update(rawBody).digest();
    if (
      received.length !== expected.length ||
      !timingSafeEqual(received, expected)
    )
      throw commercialError(
        'SIGNNOW_WEBHOOK_UNAUTHENTICATED',
        'Invalid signing callback signature.',
        'AUTHENTICATION',
      );
    let payload: unknown;
    try {
      payload = JSON.parse(Buffer.from(rawBody).toString('utf8')) as unknown;
    } catch {
      throw commercialError(
        'SIGNNOW_WEBHOOK_PAYLOAD_INVALID',
        'Invalid signing callback.',
        'VALIDATION',
      );
    }
    const envelope = object(payload);
    const meta = object(envelope['meta']);
    const content = object(envelope['content']);
    const eventType = meta['event'];
    const timestamp = meta['timestamp'];
    const documentId = content['document_id'];
    if (
      typeof eventType !== 'string' ||
      typeof documentId !== 'string' ||
      !/^[a-f0-9]{40}$/i.test(documentId) ||
      typeof timestamp !== 'number' ||
      !Number.isSafeInteger(timestamp) ||
      timestamp <= 0
    )
      throw commercialError(
        'SIGNNOW_WEBHOOK_PAYLOAD_INVALID',
        'Invalid signing callback.',
        'VALIDATION',
      );
    if (!SUPPORTED_EVENTS.has(eventType)) return { accepted: true };
    const providerEnvironment = this.signNow.environment();
    const externalEventRef = sha256(
      canonicalJson({
        providerEnvironment,
        eventType,
        documentId,
        timestamp,
        initiatorId:
          typeof meta['initiator_id'] === 'string'
            ? meta['initiator_id']
            : null,
      }),
    );
    // Raw bytes and meta.access_token are deliberately never persisted or logged.
    const payloadHash = sha256(
      canonicalJson({ eventType, documentId, timestamp }),
    );
    const outcome = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.actor_scope','SIGNNOW_WEBHOOK',true),set_config('app.orca_action','signnow_event.create',true),
        set_config('app.signnow_environment',${providerEnvironment},true),set_config('app.signnow_event_ref',${externalEventRef},true),
        set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true),
        set_config('app.system_job','',true),set_config('app.job_id','',true),set_config('app.warehouse','',true),
        set_config('app.is_platform_admin','false',true),set_config('app.is_worker','false',true)`;
      const existing = await tx.signNowEventReceipt.findUnique({
        where: {
          providerEnvironment_externalEventRef: {
            providerEnvironment,
            externalEventRef,
          },
        },
        select: { payloadHash: true },
      });
      if (existing && existing.payloadHash !== payloadHash)
        throw commercialError(
          'SIGNNOW_WEBHOOK_REPLAY_CONFLICT',
          'The callback reference has conflicting content.',
        );
      await tx.signNowEventReceipt.createMany({
        data: [
          {
            id: randomUUID(),
            providerEnvironment,
            externalEventRef,
            documentId,
            eventType,
            payloadHash,
          },
        ],
        skipDuplicates: true,
      });
      return { accepted: true };
    });
    void this.realtime
      ?.publishWakeup('commercial_signnow')
      .catch(() => undefined);
    void this.realtime?.publishWakeup('outbox_realtime').catch(() => undefined);
    return outcome;
  }
}
