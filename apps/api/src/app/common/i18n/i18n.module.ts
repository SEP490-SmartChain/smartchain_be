import { Global, Module } from '@nestjs/common';
import {
  AcceptLanguageResolver,
  CookieResolver,
  HeaderResolver,
  I18nModule as NestI18nModule,
  QueryResolver,
} from 'nestjs-i18n';

import {
  I18N_FALLBACK_LANGUAGE,
  InMemoryI18nLoader,
} from './in-memory-i18n.loader';
import { I18nMessageService } from './i18n-message.service';

/**
 * Language precedence: query, explicit application header, cookie, then the
 * standard browser header. Requests without a supported language use Vietnamese.
 */
@Global()
@Module({
  imports: [
    NestI18nModule.forRoot({
      fallbackLanguage: I18N_FALLBACK_LANGUAGE,
      loader: InMemoryI18nLoader,
      loaderOptions: {},
      resolvers: [
        { use: QueryResolver, options: ['lang', 'locale'] },
        new HeaderResolver(['x-lang']),
        new CookieResolver(['lang', 'locale']),
        AcceptLanguageResolver,
      ],
      logging: process.env['NODE_ENV'] !== 'production',
    }),
  ],
  providers: [I18nMessageService],
  exports: [NestI18nModule, I18nMessageService],
})
export class I18nModule {}
