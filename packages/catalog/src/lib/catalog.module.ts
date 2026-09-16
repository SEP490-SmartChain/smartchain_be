import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { DbModule } from '@smartchain/db';

import { AxiosCarrierPingClient } from './adapters/axios-carrier-ping.client';
import { CarrierEndpointResolver } from './adapters/carrier-endpoint.resolver';
import { CatalogClock } from './adapters/catalog-clock';
import { CredentialCrypto } from './adapters/credential-crypto';
import { CarrierCredentialRepository } from './ports/carrier-credential.repository';
import { CarrierPingHttpClient } from './ports/carrier-ping-http.client';
import { PrismaCarrierCredentialRepository } from './repositories/prisma-carrier-credential.repository';
import { CarrierCredentialService } from './services/carrier-credential.service';
import { CarrierPingService } from './services/carrier-ping.service';
import { CatalogService } from './services/catalog.service';

/**
 * CatalogModule — public API của package `@smartchain/catalog`.
 *
 * Quản lý danh mục kho logic, SKU, hãng vận chuyển (`carriers`) và
 * cấu hình API Key hãng vận chuyển của khách thuê (`tenant_carrier_credentials`).
 */
@Module({
  imports: [ConfigModule, DbModule],
  controllers: [],
  providers: [
    CatalogService,
    CatalogClock,
    CredentialCrypto,
    CarrierEndpointResolver,
    CarrierPingService,
    CarrierCredentialService,
    {
      provide: CarrierPingHttpClient,
      useClass: AxiosCarrierPingClient,
    },
    {
      provide: CarrierCredentialRepository,
      useClass: PrismaCarrierCredentialRepository,
    },
  ],
  exports: [
    CatalogService,
    CarrierCredentialService,
    CarrierPingService,
    CarrierEndpointResolver,
    CarrierCredentialRepository,
    CarrierPingHttpClient,
    CredentialCrypto,
  ],
})
export class CatalogModule {}
