export type LocalizedMessageArgs = Readonly<Record<string, unknown>>;

export interface LocalizedMessageDescriptor {
  key: string;
  args?: LocalizedMessageArgs;
}

const I18N_MESSAGE_PREFIX = 'i18n::';
const I18N_ARGS_SEPARATOR = '::';

/**
 * Creates a transport-neutral marker for libraries such as class-validator
 * that only accept a string message. The API exception filter resolves it at
 * the HTTP boundary, where the request language is available.
 */
export function i18nMessage(key: string, args?: LocalizedMessageArgs): string {
  if (args === undefined || Object.keys(args).length === 0) {
    return `${I18N_MESSAGE_PREFIX}${key}`;
  }

  return `${I18N_MESSAGE_PREFIX}${key}${I18N_ARGS_SEPARATOR}${JSON.stringify(args)}`;
}

/** Returns null for ordinary messages so existing literal errors remain valid. */
export function parseI18nMessage(
  value: string,
): LocalizedMessageDescriptor | null {
  if (!value.startsWith(I18N_MESSAGE_PREFIX)) {
    return null;
  }

  const encoded = value.slice(I18N_MESSAGE_PREFIX.length);
  const separatorIndex = encoded.indexOf(I18N_ARGS_SEPARATOR);
  const key =
    separatorIndex === -1 ? encoded : encoded.slice(0, separatorIndex);

  if (separatorIndex === -1) {
    return { key };
  }

  try {
    const parsed: unknown = JSON.parse(
      encoded.slice(separatorIndex + I18N_ARGS_SEPARATOR.length),
    );

    return typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? { key, args: parsed as LocalizedMessageArgs }
      : { key };
  } catch {
    return { key };
  }
}
