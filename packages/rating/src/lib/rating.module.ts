import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CatalogModule } from '@smartchain/catalog';
import { DbModule } from '@smartchain/db';
import { TariffRepository } from './repositories/tariff.repository';
import { RatingCache } from './adapters/rating-cache';

import { RatingService } from './services/rating.service';

/**
 * RatingModule — public API của package `@smartchain/rating`.
 *
 * Chỉ những gì export ở đây (và re-export trong `src/index.ts`) mới được
 * package khác nhìn thấy. Mọi thứ còn lại là nội bộ của package.
 */
@Module({
  imports: [DbModule, ConfigModule, CatalogModule],
  controllers: [],
  providers: [RatingService, TariffRepository, RatingCache],
  exports: [RatingService, TariffRepository],
})
export class RatingModule {}
