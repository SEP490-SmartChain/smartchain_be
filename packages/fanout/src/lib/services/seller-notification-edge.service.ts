import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { PrismaService } from '@orca/db';
import {
  ApplicationError,
  isEventUuid,
  type SellerNotificationIdentity,
  type SellerNotificationSource,
} from '@orca/shared';

import { SellerNotificationService } from './seller-notification.service';

type Family = SellerNotificationSource['family'];
type DirectoryOwner = Pick<
  SellerNotificationIdentity,
  'tenantId' | 'sellerUserId'
>;
type DeliveryTicket = DirectoryOwner & {
  id: string;
  family: Family;
  expiresAt: number;
};
type PdfReader = (
  context: SellerNotificationIdentity & { action: 'finance.read' },
  kind: 'invoice' | 'statement',
  id: string,
) => Promise<Buffer>;

const SELLERS_PER_POLL = 10;
const NOTICES_PER_SELLER = 2;
const TICKET_TTL_MS = 15 * 60_000;

function denied(): ApplicationError {
  return new ApplicationError({
    category: 'AUTHENTICATION',
    code: 'SELLER_NOTIFICATION.EDGE_UNAUTHENTICATED',
    message: 'An authorized notification integration credential is required.',
    messageKey: 'common.unauthenticated',
  });
}

function equal(left: string, right: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(left), digest(right));
}

function notificationActor(owner: DirectoryOwner): SellerNotificationIdentity {
  return {
    actorScope: 'TENANT',
    sellerUserId: owner.sellerUserId,
    tenantId: owner.tenantId,
  };
}

/** Authenticated integration operations only. Owner credentials are never provisioned to the edge. */
export class SellerNotificationEdgeService {
  constructor(
    private readonly db: PrismaService,
    private readonly notices: SellerNotificationService,
    private readonly pdf: PdfReader,
    private readonly accessKey: string,
    private readonly ticketKey: string,
    private readonly allowedTenantId: string | null = null,
    private readonly now: () => number = Date.now,
  ) {}

  private authenticate(key: string | undefined): void {
    if (
      this.accessKey.length < 32 ||
      this.ticketKey.length < 16 ||
      !key ||
      key.length > 256 ||
      !equal(this.accessKey, key)
    )
      throw denied();
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.ticketKey)
      .update('orca:seller-notice:v1:')
      .update(payload)
      .digest('base64url');
  }

  private issue(owner: DirectoryOwner, id: string, family: Family): string {
    const ticket: DeliveryTicket = {
      ...owner,
      id,
      family,
      expiresAt: this.now() + TICKET_TTL_MS,
    };
    const payload = Buffer.from(JSON.stringify(ticket)).toString('base64url');
    return `${payload}.${this.sign(payload)}`;
  }

  private verify(ticket: string): DeliveryTicket {
    const [payload, signature, extra] = ticket.split('.');
    if (
      !payload ||
      !signature ||
      extra !== undefined ||
      !equal(this.sign(payload), signature)
    )
      throw denied();
    // Only content signed by this service can reach JSON parsing.
    const value = JSON.parse(
      Buffer.from(payload, 'base64url').toString(),
    ) as Partial<DeliveryTicket>;
    if (
      !isEventUuid(value.id) ||
      !isEventUuid(value.tenantId) ||
      !isEventUuid(value.sellerUserId) ||
      (this.allowedTenantId !== null &&
        value.tenantId !== this.allowedTenantId) ||
      (value.family !== 'BILLING' && value.family !== 'ORDERS') ||
      typeof value.expiresAt !== 'number' ||
      value.expiresAt <= this.now()
    )
      throw denied();
    return {
      id: value.id,
      family: value.family,
      tenantId: value.tenantId,
      sellerUserId: value.sellerUserId,
      expiresAt: value.expiresAt,
    };
  }

  async poll(key: string | undefined, family: Family, cursor?: string) {
    this.authenticate(key);
    const owners = await this.db.withSystemJobContext(
      'seller_notice_directory',
      'seller_notification.read',
      (tx) =>
        tx.$queryRaw<
          DirectoryOwner[]
        >`SELECT * FROM public.orca_seller_notice_owners(${this.allowedTenantId ? null : (cursor ?? null)}::uuid, ${this.allowedTenantId}::uuid)`,
    );
    const page = owners.slice(0, SELLERS_PER_POLL);
    const items: { ticket: string }[] = [];
    let deferredSellers = 0;
    for (const owner of page) {
      const actor = notificationActor(owner);
      try {
        await this.notices.refresh(
          { ...actor, action: 'seller_notification.create' },
          family,
        );
        const pending = await this.notices.pending(
          { ...actor, action: 'seller_notification.read' },
          family,
          NOTICES_PER_SELLER,
        );
        for (const item of pending.items) {
          items.push({ ticket: this.issue(owner, item.id, family) });
        }
      } catch (error) {
        if (
          error instanceof ApplicationError &&
          error.code === 'SELLER_NOTIFICATION.FORBIDDEN'
        ) {
          // A role may be revoked between directory selection and the live Owner check.
          deferredSellers++;
          continue;
        }
        throw error;
      }
    }
    return {
      items,
      deferredSellers,
      nextCursor:
        owners.length > SELLERS_PER_POLL
          ? (page.at(-1)?.tenantId ?? null)
          : null,
    };
  }

  async claim(key: string | undefined, ticket: string, claimRef: string) {
    this.authenticate(key);
    const delivery = this.verify(ticket);
    const actor = notificationActor(delivery);
    const notice = await this.notices.get(delivery.id, {
      ...actor,
      action: 'seller_notification.read',
    });
    if (notice.family !== delivery.family) throw denied();
    if (notice.status !== 'PENDING') return { shouldSend: false as const };

    const { topic, resourceId } = notice.payload;
    const pdf =
      notice.family === 'BILLING'
        ? await this.pdf(
            { ...actor, action: 'finance.read' },
            topic.startsWith('invoice.') ? 'invoice' : 'statement',
            resourceId,
          )
        : null;
    if (
      pdf &&
      (pdf.length > 4 * 1024 * 1024 ||
        pdf.subarray(0, 5).toString() !== '%PDF-')
    )
      throw new ApplicationError({
        category: 'BUSINESS_RULE',
        code: 'SELLER_NOTIFICATION.EDGE_DOCUMENT_INVALID',
        message:
          'The financial document could not be attached to this notification.',
      });
    try {
      const claim = await this.notices.claim(delivery.id, claimRef, {
        ...actor,
        action: 'seller_notification.update',
      });
      return claim.shouldSend
        ? {
            shouldSend: true as const,
            notice: claim,
            documentBase64: pdf?.toString('base64') ?? null,
          }
        : { shouldSend: false as const };
    } catch (error) {
      if (
        error instanceof ApplicationError &&
        error.code === 'SELLER_NOTIFICATION.CLAIM_CONFLICT'
      )
        return { shouldSend: false as const };
      throw error;
    }
  }

  async outcome(
    key: string | undefined,
    ticket: string,
    claimRef: string,
    status: 'DELIVERED' | 'FAILED' | 'UNKNOWN',
  ) {
    this.authenticate(key);
    const delivery = this.verify(ticket);
    const result = await this.notices.outcome(delivery.id, claimRef, status, {
      ...notificationActor(delivery),
      action: 'seller_notification.update',
    });
    return { status: result.status };
  }
}
