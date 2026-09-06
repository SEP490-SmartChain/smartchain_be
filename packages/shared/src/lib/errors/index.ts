import type { LocalizedMessageArgs } from '../i18n';

export type ApplicationErrorCategory =
  | 'VALIDATION'
  | 'AUTHENTICATION'
  | 'AUTHORIZATION'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'BUSINESS_RULE'
  | 'RATE_LIMIT'
  | 'DEPENDENCY_RESPONSE'
  | 'DEPENDENCY_UNAVAILABLE'
  | 'DEPENDENCY_TIMEOUT'
  | 'UNEXPECTED';

export interface ApplicationErrorOptions {
  category: ApplicationErrorCategory;
  code: string;
  /** Safe fallback for logs and non-HTTP consumers. */
  message: string;
  /** Optional user-facing translation resolved only at the transport boundary. */
  messageKey?: string;
  messageArgs?: LocalizedMessageArgs;
  details?: unknown;
  retryable?: boolean;
  cause?: unknown;
}

/**
 * Transport-agnostic failure raised by application/domain services.
 * HTTP status mapping belongs to the API exception filter.
 */
export class ApplicationError extends Error {
  override readonly name = 'ApplicationError';
  readonly category: ApplicationErrorCategory;
  readonly code: string;
  readonly messageKey?: string;
  readonly messageArgs?: LocalizedMessageArgs;
  readonly details?: unknown;
  readonly retryable: boolean;

  constructor(options: ApplicationErrorOptions) {
    super(options.message, { cause: options.cause });
    this.category = options.category;
    this.code = options.code;
    this.messageKey = options.messageKey;
    this.messageArgs = options.messageArgs;
    this.details = options.details;
    this.retryable = options.retryable ?? false;
  }
}
