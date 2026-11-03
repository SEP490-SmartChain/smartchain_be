import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { PrismaService } from '@orca/db';

import { commercialError } from '../domain/commercial.errors';
import { canonicalJson, sha256 } from '../domain/commercial.rules';
import {
  parseSepayTransfer,
  verifySepaySignature,
  type SepayTransfer,
} from '../domain/sepay-webhook';

const MAX_BODY_BYTES = 64 * 1024;

export interface SepayWebhookRequest {
  readonly rawBody: Uint8Array | undefined;
  readonly signature: string | undefined;
  readonly timestamp: string | undefined;
}

/** UNMATCHED = verified evidence with no receipt; the Accountant resolves it manually (UC-127). */
export type SepayMatchStatus = 'POSTED' | 'UNMATCHED';

export interface SepayWebhookResult {
  readonly accepted: true;
  readonly recorded: boolean;
  readonly match: SepayMatchStatus | null;
}

/**
 * An authenticated inbound transfer becomes immutable evidence. Money is posted only when the
 * transfer content names exactly one ISSUED onboarding invoice and the amount equals its
 * outstanding obligations; anything else is left UNMATCHED and posts nothing (BR-61).
 */
@Injectable()
export class SepayWebhookService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async receive(request: SepayWebhookRequest): Promise<SepayWebhookResult> {
    const secret = this.config.get<string>('SEPAY_WEBHOOK_SECRET')?.trim();
    const accountNumber = this.config
      .get<string>('SEPAY_ACCOUNT_NUMBER')
      ?.trim();
    if (!secret || !accountNumber)
      throw commercialError(
        'SEPAY_WEBHOOK_NOT_CONFIGURED',
        'The payment callback endpoint is not configured.',
        'DEPENDENCY_UNAVAILABLE',
      );
    const raw = request.rawBody;
    if (!raw || raw.length === 0 || raw.length > MAX_BODY_BYTES)
      throw commercialError(
        'SEPAY_WEBHOOK_UNAUTHENTICATED',
        'Invalid payment callback signature.',
        'AUTHENTICATION',
      );
    verifySepaySignature({
      secret,
      rawBody: raw,
      signature: request.signature,
      timestamp: request.timestamp,
      now: new Date(),
    });
    const transfer = parseSepayTransfer(raw);
    // Outgoing transfers and other accounts are not ORCA receipts; acknowledge so SePay stops retrying.
    if (transfer.direction !== 'in' || transfer.accountNumber !== accountNumber)
      return { accepted: true, recorded: false, match: null };
    const match = await this.record(transfer, accountNumber);
    return { accepted: true, recorded: true, match };
  }

  private async record(
    transfer: SepayTransfer,
    merchantRef: string,
  ): Promise<SepayMatchStatus> {
    const environment =
      this.config.get<string>('NODE_ENV') === 'production'
        ? 'PRODUCTION'
        : 'SANDBOX';
    const ref = transfer.providerTransactionId;
    const payloadHash = sha256(canonicalJson({ ...transfer }));
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.actor_scope','SEPAY_WEBHOOK',true),set_config('app.orca_action','sepay_webhook.create',true),
        set_config('app.sepay_environment',${environment},true),set_config('app.sepay_merchant',${merchantRef},true),set_config('app.sepay_event_ref',${ref},true),
        set_config('app.seller_user','',true),set_config('app.platform_user','',true),set_config('app.current_tenant','',true),
        set_config('app.system_job','',true),set_config('app.job_id','',true),set_config('app.warehouse','',true),
        set_config('app.is_platform_admin','false',true),set_config('app.is_worker','false',true)`;
      await tx.paymentNotification.createMany({
        data: [
          {
            id: randomUUID(),
            provider: 'SEPAY',
            environment,
            merchantRef,
            externalNotificationRef: ref,
            authenticated: true,
            payloadHash,
            maskedPayload: {
              version: '1.0',
              amountVnd: transfer.amountVnd,
              accountNumberLast4: transfer.accountNumber.slice(-4),
              gateway: transfer.gateway,
              code: transfer.code,
              content: transfer.content,
              referenceCodeHash: transfer.referenceCode
                ? sha256(transfer.referenceCode)
                : null,
              transactionDate: transfer.transactionDate,
            },
            receivedAt: new Date(),
            processingState: 'VERIFIED',
          },
        ],
        // Retries and manual resends collapse onto the unique provider transaction id.
        skipDuplicates: true,
      });
      const stored = await tx.paymentNotification.findUnique({
        where: {
          provider_environment_merchantRef_externalNotificationRef: {
            provider: 'SEPAY',
            environment,
            merchantRef,
            externalNotificationRef: ref,
          },
        },
        select: { id: true, payloadHash: true },
      });
      if (!stored || stored.payloadHash !== payloadHash)
        throw commercialError(
          'SEPAY_WEBHOOK_REPLAY_CONFLICT',
          'The transaction reference has conflicting content.',
        );
      // One SQL function matches "ORCA <invoice no>" + exact outstanding amount and posts the
      // receipt, allocations, ledger and outbox event atomically and at most once per SePay id.
      const result = await tx.$queryRaw<
        { status: SepayMatchStatus }[]
      >`SELECT orca_sepay_post_receipt(${stored.id}::uuid) AS status`;
      const status = result[0]?.status;
      if (status !== 'POSTED' && status !== 'UNMATCHED')
        throw commercialError(
          'SEPAY_WEBHOOK_MATCH_FAILED',
          'The payment callback could not be matched safely.',
          'DEPENDENCY_UNAVAILABLE',
        );
      return status;
    });
  }
}
