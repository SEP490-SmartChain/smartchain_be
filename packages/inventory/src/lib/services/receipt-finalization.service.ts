import { Injectable } from '@nestjs/common';
import type { OrcaRlsContext } from '@orca/db';

import type { AutoReceiptStockResult } from '../domain/receipt-stock';
import type { ReceiptReviewInput } from '../domain/receipt-review';
import { ReceiptReviewService } from './receipt-review.service';
import { ReceiptStockService } from './receipt-stock.service';

/**
 * Staff finalization followed by automatic recognition into staging bins. The two steps keep
 * separate transactions and RLS actions; recognition is idempotent per physical record, so a
 * failed or pending recognition never undoes the committed receipt decision.
 */
@Injectable()
export class ReceiptFinalizationService {
  constructor(
    private readonly reviews: ReceiptReviewService,
    private readonly stock: ReceiptStockService,
  ) {}

  async finalize(
    asnId: string,
    input: ReceiptReviewInput,
    context: OrcaRlsContext,
  ): Promise<
    Awaited<ReturnType<ReceiptReviewService['finalize']>> & {
      readonly stock: AutoReceiptStockResult;
    }
  > {
    const review = await this.reviews.finalize(asnId, input, context);
    const stock = await this.stock.receiveFinalized(asnId, {
      ...context,
      action: 'inventory.update',
    });
    return { ...review, stock };
  }
}
