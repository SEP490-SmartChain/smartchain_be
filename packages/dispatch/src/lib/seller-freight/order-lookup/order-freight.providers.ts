import type { Provider } from '@nestjs/common';

import { OrderFreightPort } from '../shared/ports';
import { OrderFreightService } from './order-freight.service';

export const SELLER_FREIGHT_ORDER_PROVIDERS: Provider[] = [
  OrderFreightService,
  { provide: OrderFreightPort, useExisting: OrderFreightService },
];
