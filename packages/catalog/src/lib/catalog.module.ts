import { Module } from '@nestjs/common';

import { PrismaProductRepository } from './repositories/prisma-product.repository';
import { ProductRepository } from './repositories/product.repository';
import { CatalogService } from './services/catalog.service';

/**
 * CatalogModule — public API của package `@smartchain/catalog`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [],
  controllers: [],
  providers: [
    CatalogService,
    { provide: ProductRepository, useClass: PrismaProductRepository },
  ],
  exports: [CatalogService],
})
export class CatalogModule {}
