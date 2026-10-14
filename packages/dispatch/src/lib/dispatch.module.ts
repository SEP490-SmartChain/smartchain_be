import {
  Module,
  type DynamicModule,
  type ModuleMetadata,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from '@smartchain/db';
import { CatalogModule } from '@smartchain/catalog';
import { RatingModule } from '@smartchain/rating';
import { RulesModule } from '@smartchain/rules';
import { DispatchRepository } from './repositories/dispatch.repository';
import { RedisCarrierBreaker } from './adapters/redis-carrier-breaker';

import { DispatchService } from './services/dispatch.service';
import { RealCarrierBookingClient } from './adapters/real-carrier-booking.client';
import { AxiosCarrierBookingHttpClient } from './adapters/axios-carrier-booking.client';
import {
  Mock3plCarrierBookingClient,
  RoutingCarrierBookingClient,
} from './adapters/mock3pl-carrier-booking.client';
import {
  CarrierBookingClient,
  CarrierBookingHttpClient,
} from './ports/carrier-booking.client';

/**
 * DispatchModule — public API của package `@smartchain/dispatch`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [ConfigModule, DbModule, CatalogModule, RatingModule, RulesModule],
  controllers: [],
  providers: [
    DispatchService,
    DispatchRepository,
    RedisCarrierBreaker,
    RealCarrierBookingClient,
    Mock3plCarrierBookingClient,
    RoutingCarrierBookingClient,
    { provide: CarrierBookingClient, useExisting: RoutingCarrierBookingClient },
    {
      provide: CarrierBookingHttpClient,
      useClass: AxiosCarrierBookingHttpClient,
    },
  ],
  exports: [
    DispatchService,
    CarrierBookingClient,
    DispatchRepository,
    RedisCarrierBreaker,
  ],
})
export class DispatchModule {
  static register(options: {
    imports: NonNullable<ModuleMetadata['imports']>;
  }): DynamicModule {
    return { module: DispatchModule, imports: options.imports };
  }
}
