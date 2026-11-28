import type { Provider } from '@nestjs/common';

import {
  CarrierPreviewPort,
  EstimateDirectoryPort,
  EstimateLimitPort,
  OrderFreightProjectionPort,
  OriginScopePort,
} from '../shared/ports';
import { PrismaOrderFreightProjectionAdapter } from './prisma-order-freight-projection.adapter';
import { RedisSellerFreightRateLimiter } from './redis-seller-freight-rate-limiter';
import { SellerEstimateDirectoryAdapter } from './seller-estimate-directory.adapter';
import { FreightMarkupReader } from './freight-markup.reader';

export const SELLER_FREIGHT_RUNTIME_PROVIDERS: Provider[] = [
  FreightMarkupReader,
  SellerEstimateDirectoryAdapter,
  { provide: OriginScopePort, useExisting: SellerEstimateDirectoryAdapter },
  {
    provide: EstimateDirectoryPort,
    useExisting: SellerEstimateDirectoryAdapter,
  },
  { provide: CarrierPreviewPort, useExisting: SellerEstimateDirectoryAdapter },
  RedisSellerFreightRateLimiter,
  { provide: EstimateLimitPort, useExisting: RedisSellerFreightRateLimiter },
  PrismaOrderFreightProjectionAdapter,
  {
    provide: OrderFreightProjectionPort,
    useExisting: PrismaOrderFreightProjectionAdapter,
  },
];
