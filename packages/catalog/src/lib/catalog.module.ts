import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from '@smartchain/db';

import { AxiosCarrierPingClient } from './adapters/axios-carrier-ping.client';
import { CarrierEndpointResolver } from './adapters/carrier-endpoint.resolver';
import { CatalogClock } from './adapters/catalog-clock';
import { CredentialCrypto } from './adapters/credential-crypto';
import { RedisProductSyncRateLimiter } from './adapters/redis-product-sync-rate-limiter';
import { CarrierCredentialRepository } from './ports/carrier-credential.repository';
import { CarrierPingHttpClient } from './ports/carrier-ping-http.client';
import { ProductSyncRateLimiter } from './ports/product-sync-rate-limiter.port';
import { CarrierManagementRepository } from './repositories/carrier-management.repository';
import { PrismaCarrierCredentialRepository } from './repositories/prisma-carrier-credential.repository';
import { PrismaProductRepository } from './repositories/prisma-product.repository';
import { PrismaWarehouseRepository } from './repositories/prisma-warehouse.repository';
import { ProductRepository } from './repositories/product.repository';
import { WarehouseRepository } from './repositories/warehouse.repository';
import { CarrierCredentialService } from './services/carrier-credential.service';
import { CarrierManagementService } from './services/carrier-management.service';
import { CarrierPingService } from './services/carrier-ping.service';
import { CatalogService } from './services/catalog.service';
import { WarehouseService } from './services/warehouse.service';

/**
 * CatalogModule — public API của package `@smartchain/catalog`.
 *
 * Quản lý danh mục kho logic, SKU, hãng vận chuyển (`carriers`) và
 * cấu hình API Key hãng vận chuyển của khách thuê (`tenant_carrier_credentials`).
 * Bao gồm: Warehouse management (SS-449, SS-443, SS-455, SS-461).
 * Tham khảo Package Diagram: Report 4, trang 11.
 */
@Module({
  imports: [ConfigModule, DbModule],
  controllers: [],
  providers: [
    CatalogService,
    CarrierManagementRepository,
    CarrierManagementService,
    CatalogClock,
    CredentialCrypto,
    CarrierEndpointResolver,
    CarrierPingService,
    CarrierCredentialService,
    WarehouseService,
    {
      provide: CarrierPingHttpClient,
      useClass: AxiosCarrierPingClient,
    },
    {
      provide: CarrierCredentialRepository,
      useClass: PrismaCarrierCredentialRepository,
    },
    { provide: WarehouseRepository, useClass: PrismaWarehouseRepository },
    { provide: ProductRepository, useClass: PrismaProductRepository },
    RedisProductSyncRateLimiter,
    {
      provide: ProductSyncRateLimiter,
      useExisting: RedisProductSyncRateLimiter,
    },
  ],
  exports: [
    CatalogService,
    CarrierManagementService,
    CarrierCredentialService,
    CarrierPingService,
    CarrierEndpointResolver,
    CarrierCredentialRepository,
    CarrierPingHttpClient,
    CredentialCrypto,
    WarehouseService,
  ],
})
export class CatalogModule {}
