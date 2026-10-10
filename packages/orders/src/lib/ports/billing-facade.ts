import { Injectable } from '@nestjs/common';

/** SS-1164: replace this week-1 stub with the billing implementation before week 7. */
@Injectable()
export class BillingFacade {
  canAcceptOrder(_tenantId: string): Promise<boolean> {
    return Promise.resolve(true);
  }
}
