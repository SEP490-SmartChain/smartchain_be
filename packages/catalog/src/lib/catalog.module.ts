import { Module } from '@nestjs/common';

import { DbModule } from '@smartchain/db';

import { PrismaWarehouseRepository } from './repositories/prisma-warehouse.repository';
import { WarehouseRepository } from './repositories/warehouse.repository';
import { PrismaProductRepository } from './repositories/prisma-product.repository';
import { ProductRepository } from './repositories/product.repository';
import { CatalogService } from './services/catalog.service';
import { WarehouseService } from './services/warehouse.service';

/**
 * CatalogModule — quản lý toàn bộ nghiệp vụ Catalog.
 * Bao gồm: Warehouse management (SS-449, SS-443, SS-455, SS-461).
 * Tham khảo Package Diagram: Report 4, trang 11.
 */
@Module({
  imports: [DbModule],
  controllers: [],
  providers: [
    CatalogService,
    WarehouseService,
    { provide: WarehouseRepository, useClass: PrismaWarehouseRepository },
    { provide: ProductRepository, useClass: PrismaProductRepository },
  ],
  exports: [CatalogService, WarehouseService],
})
export class CatalogModule {}
