export type LocalizedMessageArgs = Readonly<Record<string, unknown>>;

export interface LocalizedMessageDescriptor {
  key: string;
  args?: LocalizedMessageArgs;
  /** Field path such as `items.3.weightG`, present for nested/field markers. */
  path?: string;
}

const I18N_MESSAGE_PREFIX = 'i18n::';
const I18N_ARGS_SEPARATOR = '::';
const PATH_MARKER_SEPARATOR = `.${I18N_MESSAGE_PREFIX}`;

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

/**
 * Marker whose message names the failing field. class-validator replaces the
 * `$property` token, and Nest's ValidationPipe prepends the parent path of a
 * nested DTO, so an ERP batch error reads `items.3.weightG` instead of an
 * anonymous message the caller cannot map back to a row.
 */
export function i18nFieldMessage(
  key: string,
  args?: LocalizedMessageArgs,
): string {
  return `$property.${i18nMessage(key, args)}`;
}

/** Returns null for ordinary messages so existing literal errors remain valid. */
export function parseI18nMessage(
  value: string,
): LocalizedMessageDescriptor | null {
  if (!value.startsWith(I18N_MESSAGE_PREFIX)) {
    const pathEnd = value.indexOf(PATH_MARKER_SEPARATOR);
    if (pathEnd <= 0) {
      return null;
    }
    const marker = parseI18nMessage(value.slice(pathEnd + 1));
    return marker === null
      ? null
      : { ...marker, path: value.slice(0, pathEnd) };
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
