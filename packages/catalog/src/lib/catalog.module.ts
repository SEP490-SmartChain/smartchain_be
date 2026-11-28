import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from '@orca/db';
import { RoutingTargetDirectory } from '@orca/shared';
import { CatalogRoutingTargetDirectory } from './services/routing-target-directory';

import { AxiosCarrierPingClient } from './adapters/axios-carrier-ping.client';
import { CarrierEndpointResolver } from './adapters/carrier-endpoint.resolver';
import { CatalogClock } from './adapters/catalog-clock';
import { CredentialCrypto } from './adapters/credential-crypto';
import { RedisProductSyncRateLimiter } from './adapters/redis-product-sync-rate-limiter';
import { CarrierPingHttpClient } from './ports/carrier-ping-http.client';
import { ProductSyncRateLimiter } from './ports/product-sync-rate-limiter.port';
import { CarrierCatalogWriteRepository } from './repositories/carrier-catalog-write.repository';
import { CarrierManagementRepository } from './repositories/carrier-management.repository';
import { PrismaCarrierAccountRepository } from './repositories/prisma-carrier-account.repository';
import { PrismaProductRepository } from './repositories/prisma-product.repository';
import { ProductRepository } from './repositories/product.repository';
import { CarrierAccountService } from './services/carrier-account.service';
import { DispatchCarrierDirectory } from './services/dispatch-carrier-directory';
import { CarrierCatalogAdminService } from './services/carrier-catalog-admin.service';
import { CarrierManagementService } from './services/carrier-management.service';
import { RatingCatalogueService } from './services/rating-catalogue.service';
import { CarrierPingService } from './services/carrier-ping.service';
import { CarrierRateQuoteService } from './services/carrier-rate-quote.service';
import { CatalogService } from './services/catalog.service';
import { WarehouseModule } from './warehouse.module';
import { OrderAddressDirectory } from './services/order-address-directory';
import { OrderAddressApiClient } from './adapters/order-address-api.client';
import { OrderLocationsService } from './services/order-locations.service';
import { SellerCarrierMaterialPort } from './seller-freight/shared';
import { PrismaSellerFreightCatalogAdapter } from './seller-freight/runtime';

/**
 * CatalogModule — public API của package `@orca/catalog`.
 *
 * Quản lý SKU, danh mục hãng và tài khoản hãng thuộc platform theo kho.
 * WarehouseModule cung cấp quản trị kho platform và metadata được phân quyền.
 */
@Module({
  imports: [ConfigModule, DbModule, WarehouseModule],
  controllers: [],
  providers: [
    DispatchCarrierDirectory,
    RatingCatalogueService,
    CatalogService,
    CatalogRoutingTargetDirectory,
    {
      provide: RoutingTargetDirectory,
      useExisting: CatalogRoutingTargetDirectory,
    },
    OrderLocationsService,
    OrderAddressDirectory,
    CarrierManagementRepository,
    CarrierManagementService,
    CarrierCatalogWriteRepository,
    CarrierCatalogAdminService,
    CatalogClock,
    OrderAddressApiClient,
    CredentialCrypto,
    CarrierEndpointResolver,
    CarrierPingService,
    CarrierRateQuoteService,
    CarrierAccountService,
    PrismaCarrierAccountRepository,
    {
      provide: CarrierPingHttpClient,
      useClass: AxiosCarrierPingClient,
    },
    { provide: ProductRepository, useClass: PrismaProductRepository },
    RedisProductSyncRateLimiter,
    {
      provide: ProductSyncRateLimiter,
      useExisting: RedisProductSyncRateLimiter,
    },
    PrismaSellerFreightCatalogAdapter,
    {
      provide: SellerCarrierMaterialPort,
      useExisting: PrismaSellerFreightCatalogAdapter,
    },
  ],
  exports: [
    DispatchCarrierDirectory,
    RatingCatalogueService,
    RoutingTargetDirectory,
    CatalogService,
    OrderLocationsService,
    OrderAddressDirectory,
    CarrierManagementService,
    CarrierCatalogAdminService,
    CarrierAccountService,
    CarrierPingService,
    CarrierRateQuoteService,
    CarrierEndpointResolver,
    CarrierPingHttpClient,
    CredentialCrypto,
    WarehouseModule,
    PrismaSellerFreightCatalogAdapter,
    SellerCarrierMaterialPort,
  ],
})
export class CatalogModule {}
