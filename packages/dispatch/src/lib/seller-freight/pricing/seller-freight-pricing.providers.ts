import type { Provider } from '@nestjs/common';

import { OrderParcelQuotePort, SellerQuotePort } from '../shared/ports';
import { SellerQuoteService } from './seller-quote.service';

export const SELLER_FREIGHT_PRICING_PROVIDERS: Provider[] = [
  SellerQuoteService,
  { provide: SellerQuotePort, useExisting: SellerQuoteService },
  { provide: OrderParcelQuotePort, useExisting: SellerQuoteService },
];
