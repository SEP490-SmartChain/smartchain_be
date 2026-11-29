import { Injectable } from '@nestjs/common';
import { PrismaService } from '@orca/db';

import type { QuoteActor } from '../shared/entities';

export interface FreightMarkup {
  readonly markupVnd: string;
  readonly version: number;
}

export function freightSaleVnd(purchaseVnd: string, markupVnd: string): string {
  return (BigInt(purchaseVnd) + BigInt(markupVnd)).toString();
}

@Injectable()
export class FreightMarkupReader {
  constructor(private readonly db: PrismaService) {}

  async forSeller(actor: QuoteActor): Promise<FreightMarkup> {
    return this.db.withOrcaActor(
      {
        actorScope: 'TENANT',
        action: 'freight_quote.read',
        tenantId: actor.tenantId,
        sellerUserId: actor.sellerUserId,
      },
      async (tx) => {
        const [row] = await tx.$queryRaw<{ markup: FreightMarkup }[]>`
          SELECT public.orca_freight_markup() AS markup
        `;
        if (!row) throw new Error('Freight markup setting missing');
        return row.markup;
      },
    );
  }

  async forDispatch(jobId: string, tenantId: string): Promise<FreightMarkup> {
    return this.db.withSystemJobContext(
      'dispatch_booking',
      'shipment.create',
      async (tx) => {
        const [row] = await tx.$queryRaw<{ markup: FreightMarkup }[]>`
          SELECT public.orca_freight_markup() AS markup
        `;
        if (!row) throw new Error('Freight markup setting missing');
        return row.markup;
      },
      { jobId, tenantId },
    );
  }
}
