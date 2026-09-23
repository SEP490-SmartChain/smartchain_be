import { Injectable } from '@nestjs/common';
import { I18nContext } from 'nestjs-i18n';

import {
  type LocalizedMessageArgs,
  parseI18nMessage,
} from '@smartchain/shared';

@Injectable()
export class I18nMessageService {
  translate(
    key: string,
    fallback: string,
    args?: LocalizedMessageArgs,
  ): string {
    const context = I18nContext.current();
    if (context === undefined) {
      return fallback;
    }

    const translated: unknown = context.t(key, {
      defaultValue: fallback,
      ...(args === undefined ? {} : { args }),
    });

    return typeof translated === 'string' ? translated : fallback;
  }

  /** Resolves class-validator markers while preserving ordinary messages. */
  translateText(value: string): string {
    const descriptor = parseI18nMessage(value);
    if (descriptor === null) {
      return value;
    }

    const translated = this.translate(
      descriptor.key,
      descriptor.key,
      descriptor.args,
    );
    return descriptor.path === undefined
      ? translated
      : `${descriptor.path}: ${translated}`;
  }
}
