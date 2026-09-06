import { Injectable } from '@nestjs/common';
import { I18nLoader, type I18nTranslation } from 'nestjs-i18n';
import type { Observable } from 'rxjs';

import enTranslations from './translations/en.json';
import viTranslations from './translations/vi.json';

/**
 * Static imports keep translations inside the application bundle. This avoids
 * runtime paths behaving differently between Nx development and production.
 */
export const I18N_TRANSLATIONS: Record<string, unknown> = {
  en: enTranslations,
  vi: viTranslations,
};

export const I18N_FALLBACK_LANGUAGE = 'vi';
export const I18N_SUPPORTED_LANGUAGES = Object.keys(I18N_TRANSLATIONS);

@Injectable()
export class InMemoryI18nLoader extends I18nLoader {
  languages(): Promise<string[] | Observable<string[]>> {
    return Promise.resolve(I18N_SUPPORTED_LANGUAGES);
  }

  load(): Promise<I18nTranslation | Observable<I18nTranslation>> {
    return Promise.resolve(I18N_TRANSLATIONS as I18nTranslation);
  }
}
