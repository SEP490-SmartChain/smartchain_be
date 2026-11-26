import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { PrismaService, type OrcaRlsContext } from '@orca/db';
import {
  ApplicationError,
  isEventUuid,
  type AsnReceivedPayloadV1,
} from '@orca/shared';

import { ReceiptNotificationService } from './receipt-notification.service';

const PAGE_SIZE = 20;
const TICKET_TTL_MS = 15 * 60_000;
const TICKET_PURPOSE = 'orca:asn-receipt-notice:v1:';
const UTC_INSTANT = /^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

interface Cursor {
  readonly id: string;
  readonly createdAt: string;
}
interface TicketOwner {
  readonly id: string;
  readonly tenantId: string;
  readonly sellerUserId: string;
}
interface Ticket extends TicketOwner {
  readonly expiresAt: number;
}
interface Candidate extends TicketOwner {
  readonly createdAt: string;
}
interface EdgeConfig {
  readonly accessKey: string;
  readonly ticketKey: string;
  readonly eligibleFrom: string;
  readonly allowedTenantId: string | null;
}

type ClaimResult =
  | {
      readonly shouldSend: true;
      readonly notice: {
        readonly recipient: string;
        readonly payload: AsnReceivedPayloadV1;
      };
    }
  | { readonly shouldSend: false };

function denied(): ApplicationError {
  return new ApplicationError({
    category: 'AUTHENTICATION',
    code: 'RECEIPT_NOTIFICATION.EDGE_UNAUTHENTICATED',
    message:
      'An authorized ASN notification integration credential is required.',
    messageKey: 'common.unauthenticated',
  });
}

function equal(left: string, right: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(left), digest(right));
}

function ownerContext(
  ticket: Ticket,
): Extract<OrcaRlsContext, { actorScope: 'TENANT' }> {
  return {
    actorScope: 'TENANT',
    tenantId: ticket.tenantId,
    sellerUserId: ticket.sellerUserId,
    action: 'asn_notification.update',
  };
}

export class AsnReceiptNotificationEdgeService {
  constructor(
    private readonly db: PrismaService,
    private readonly notices: ReceiptNotificationService,
    private readonly config: EdgeConfig,
    private readonly now: () => number = Date.now,
  ) {}

  async poll(
    authorization: string | undefined,
    cursor?: Cursor,
  ): Promise<{ items: { ticket: string }[]; nextCursor: Cursor | null }> {
    this.authenticate(authorization);
    const rows = await this.db.withSystemJobContext(
      'asn_receipt_notice_directory',
      'asn_notification.read',
      (tx) =>
        tx.$queryRaw<Candidate[]>`
          SELECT * FROM public.orca_asn_receipt_notice_candidates(
            ${this.config.eligibleFrom}::timestamptz,
            ${this.config.allowedTenantId}::uuid,
            ${cursor?.createdAt ?? null}::timestamptz,
            ${cursor?.id ?? null}::uuid
          )`,
    );
    const page = rows.slice(0, PAGE_SIZE);
    const last = page.at(-1);
    return {
      items: page.map((candidate) => ({ ticket: this.issue(candidate) })),
      nextCursor:
        rows.length > PAGE_SIZE && last
          ? { id: last.id, createdAt: last.createdAt }
          : null,
    };
  }

  async claim(
    authorization: string | undefined,
    signedTicket: string,
    claimRef: string,
  ): Promise<ClaimResult> {
    this.authenticate(authorization);
    const ticket = this.verify(signedTicket);
    try {
      const claim = await this.notices.claim(
        ticket.id,
        { claimRef },
        ownerContext(ticket),
        this.config.eligibleFrom,
      );
      if (claim.shouldSend) {
        if (!claim.recipient) throw new Error('Missing ASN claim recipient');
        return {
          shouldSend: true,
          notice: { recipient: claim.recipient, payload: claim.payload },
        };
      }
    } catch (error) {
      if (
        !(error instanceof ApplicationError) ||
        error.code !== 'RECEIPT_NOTIFICATION.CLAIM_CONFLICT'
      )
        throw error;
    }
    return { shouldSend: false };
  }

  async outcome(
    authorization: string | undefined,
    signedTicket: string,
    claimRef: string,
    status: 'DELIVERED' | 'FAILED' | 'UNKNOWN',
  ): Promise<{ status: string }> {
    this.authenticate(authorization);
    const ticket = this.verify(signedTicket);
    const result = await this.notices.outcome(
      ticket.id,
      { claimRef, status },
      ownerContext(ticket),
    );
    return { status: result.status };
  }

  private authenticate(authorization: string | undefined): void {
    const key = authorization?.match(/^Bearer ([^\s]{32,256})$/i)?.[1];
    const { accessKey, ticketKey, eligibleFrom, allowedTenantId } = this.config;
    const cutoff = Date.parse(eligibleFrom);
    if (
      !key ||
      accessKey.length < 32 ||
      accessKey.length > 256 ||
      ticketKey.length < 32 ||
      ticketKey.length > 256 ||
      ticketKey === accessKey ||
      !UTC_INSTANT.test(eligibleFrom) ||
      !Number.isFinite(cutoff) ||
      new Date(cutoff).toISOString().slice(0, 19) !==
        eligibleFrom.slice(0, 19) ||
      (allowedTenantId !== null && !isEventUuid(allowedTenantId)) ||
      !equal(key, accessKey)
    )
      throw denied();
  }

  private signature(payload: string): string {
    return createHmac('sha256', this.config.ticketKey)
      .update(TICKET_PURPOSE)
      .update(payload)
      .digest('base64url');
  }

  private issue({ id, tenantId, sellerUserId }: TicketOwner): string {
    const ticket: Ticket = {
      id,
      tenantId,
      sellerUserId,
      expiresAt: this.now() + TICKET_TTL_MS,
    };
    const payload = Buffer.from(JSON.stringify(ticket)).toString('base64url');
    return `${payload}.${this.signature(payload)}`;
  }

  private verify(ticket: string): Ticket {
    const [payload, signature, extra] = ticket.split('.');
    if (
      ticket.length > 1024 ||
      !payload ||
      !signature ||
      extra !== undefined ||
      !equal(this.signature(payload), signature)
    )
      throw denied();

    // The issuer only signs this closed projection.
    const value = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as Partial<Ticket>;
    if (
      !isEventUuid(value.id) ||
      !isEventUuid(value.tenantId) ||
      !isEventUuid(value.sellerUserId) ||
      typeof value.expiresAt !== 'number' ||
      !Number.isSafeInteger(value.expiresAt) ||
      value.expiresAt <= this.now() ||
      (this.config.allowedTenantId !== null &&
        value.tenantId !== this.config.allowedTenantId)
    )
      throw denied();
    return {
      id: value.id,
      tenantId: value.tenantId,
      sellerUserId: value.sellerUserId,
      expiresAt: value.expiresAt,
    };
  }
}
