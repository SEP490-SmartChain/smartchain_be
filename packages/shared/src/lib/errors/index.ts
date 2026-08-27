export {};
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
  message: string;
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
  readonly details?: unknown;
  readonly retryable: boolean;

  constructor(options: ApplicationErrorOptions) {
    super(options.message, { cause: options.cause });
    this.category = options.category;
    this.code = options.code;
    this.details = options.details;
    this.retryable = options.retryable ?? false;
  }
}
