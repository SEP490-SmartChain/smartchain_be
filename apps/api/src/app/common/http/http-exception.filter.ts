import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';

import {
  ApplicationError,
  type ApplicationErrorCategory,
  type ApiErrorBody,
  type ApiErrorResponse,
  type LocalizedMessageArgs,
} from '@orca/shared';

import { I18nMessageService } from '../i18n/i18n-message.service';
import {
  getRequestId,
  getRequestPath,
  type HttpRequestContext,
} from './request-context';

interface NormalizedException extends ApiErrorBody {
  messageKey?: string;
  messageArgs?: LocalizedMessageArgs;
  logStack?: string;
}

export const CATEGORY_STATUS: Readonly<
  Record<ApplicationErrorCategory, number>
> = {
  VALIDATION: HttpStatus.BAD_REQUEST,
  AUTHENTICATION: HttpStatus.UNAUTHORIZED,
  AUTHORIZATION: HttpStatus.FORBIDDEN,
  NOT_FOUND: HttpStatus.NOT_FOUND,
  CONFLICT: HttpStatus.CONFLICT,
  BUSINESS_RULE: HttpStatus.UNPROCESSABLE_ENTITY,
  RATE_LIMIT: HttpStatus.TOO_MANY_REQUESTS,
  DEPENDENCY_RESPONSE: HttpStatus.BAD_GATEWAY,
  DEPENDENCY_UNAVAILABLE: HttpStatus.SERVICE_UNAVAILABLE,
  DEPENDENCY_TIMEOUT: HttpStatus.GATEWAY_TIMEOUT,
  UNEXPECTED: HttpStatus.INTERNAL_SERVER_ERROR,
};

const STATUS_CODE: Partial<Record<number, string>> = {
  [HttpStatus.BAD_REQUEST]: 'VALIDATION.INVALID_REQUEST',
  [HttpStatus.UNAUTHORIZED]: 'AUTH.UNAUTHENTICATED',
  [HttpStatus.FORBIDDEN]: 'AUTH.FORBIDDEN',
  [HttpStatus.NOT_FOUND]: 'COMMON.NOT_FOUND',
  [HttpStatus.CONFLICT]: 'COMMON.CONFLICT',
  [HttpStatus.UNPROCESSABLE_ENTITY]: 'BUSINESS.RULE_VIOLATION',
  [HttpStatus.TOO_MANY_REQUESTS]: 'AUTH.RATE_LIMITED',
  [HttpStatus.BAD_GATEWAY]: 'DEPENDENCY.INVALID_RESPONSE',
  [HttpStatus.SERVICE_UNAVAILABLE]: 'DEPENDENCY.UNAVAILABLE',
  [HttpStatus.GATEWAY_TIMEOUT]: 'DEPENDENCY.TIMEOUT',
};

const STATUS_MESSAGE_KEY: Partial<Record<number, string>> = {
  [HttpStatus.BAD_REQUEST]: 'common.badRequest',
  [HttpStatus.UNAUTHORIZED]: 'common.unauthenticated',
  [HttpStatus.FORBIDDEN]: 'common.forbidden',
  [HttpStatus.NOT_FOUND]: 'common.notFound',
  [HttpStatus.CONFLICT]: 'common.conflict',
  [HttpStatus.UNPROCESSABLE_ENTITY]: 'common.businessRule',
  [HttpStatus.TOO_MANY_REQUESTS]: 'common.rateLimited',
  [HttpStatus.BAD_GATEWAY]: 'common.invalidDependencyResponse',
  [HttpStatus.SERVICE_UNAVAILABLE]: 'common.dependencyUnavailable',
  [HttpStatus.GATEWAY_TIMEOUT]: 'common.dependencyTimeout',
  [HttpStatus.INTERNAL_SERVER_ERROR]: 'common.unexpected',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeApplicationError(
  error: ApplicationError,
): NormalizedException {
  const statusCode =
    error.code === 'ORDERS.PAYMENT_REQUIRED'
      ? HttpStatus.PAYMENT_REQUIRED
      : CATEGORY_STATUS[error.category];
  const isUnexpected =
    statusCode >= HttpStatus.INTERNAL_SERVER_ERROR &&
    error.category === 'UNEXPECTED';

  return {
    code: error.code,
    message: isUnexpected ? 'An unexpected error occurred' : error.message,
    statusCode,
    ...(isUnexpected
      ? { messageKey: 'common.unexpected' }
      : error.messageKey === undefined
        ? {}
        : {
            messageKey: error.messageKey,
            ...(error.messageArgs === undefined
              ? {}
              : { messageArgs: error.messageArgs }),
          }),
    ...(error.details === undefined ? {} : { details: error.details }),
    ...(error.stack === undefined ? {} : { logStack: error.stack }),
  };
}

function normalizeHttpException(error: HttpException): NormalizedException {
  const statusCode = error.getStatus();
  const response = error.getResponse();
  const body = isRecord(response) ? response : undefined;
  const responseMessage = body?.['message'];
  const exposedMessage =
    typeof response === 'string'
      ? response
      : typeof responseMessage === 'string'
        ? responseMessage
        : error.message;
  const message = Array.isArray(responseMessage)
    ? 'Validation failed'
    : statusCode >= HttpStatus.INTERNAL_SERVER_ERROR
      ? 'An unexpected error occurred'
      : exposedMessage;
  const details = Array.isArray(responseMessage)
    ? { messages: responseMessage }
    : body?.['details'];
  const explicitCode = body?.['code'];
  const explicitMessageKey = body?.['messageKey'];
  const explicitMessageArgs = body?.['messageArgs'];
  const isServerError = statusCode >= HttpStatus.INTERNAL_SERVER_ERROR;
  const messageKey = isServerError
    ? 'common.unexpected'
    : Array.isArray(responseMessage)
      ? 'validation.failed'
      : typeof explicitMessageKey === 'string'
        ? explicitMessageKey
        : typeof explicitCode === 'string'
          ? undefined
          : STATUS_MESSAGE_KEY[statusCode];

  return {
    code:
      typeof explicitCode === 'string'
        ? explicitCode
        : (STATUS_CODE[statusCode] ?? 'INTERNAL.UNEXPECTED_ERROR'),
    message,
    statusCode,
    ...(messageKey === undefined ? {} : { messageKey }),
    ...(isRecord(explicitMessageArgs)
      ? { messageArgs: explicitMessageArgs }
      : {}),
    ...(details === undefined ? {} : { details }),
    ...(error.stack === undefined ? {} : { logStack: error.stack }),
  };
}

function isApplicationError(error: unknown): error is ApplicationError {
  if (error instanceof ApplicationError) {
    return true;
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as Record<string, unknown>).name === 'ApplicationError' &&
    'code' in error &&
    typeof (error as Record<string, unknown>).code === 'string' &&
    'category' in error &&
    typeof (error as Record<string, unknown>).category === 'string'
  );
}

/**
 * body-parser ném lỗi `http-errors` (không phải `HttpException`) khi body vượt
 * giới hạn JSON. Nếu rơi vào nhánh lỗi không lường trước, client nhận 500 và
 * các hệ thống như ERP sẽ tự thử lại mãi một request không bao giờ thành công.
 */
function isPayloadTooLargeError(
  error: unknown,
): error is Record<string, unknown> {
  return (
    isRecord(error) &&
    error['type'] === 'entity.too.large' &&
    error['status'] === HttpStatus.PAYLOAD_TOO_LARGE
  );
}

function normalizeException(error: unknown): NormalizedException {
  if (isApplicationError(error)) {
    return normalizeApplicationError(error);
  }

  if (error instanceof HttpException) {
    return normalizeHttpException(error);
  }

  if (isPayloadTooLargeError(error)) {
    const limitBytes = error['limit'];
    return {
      code: 'VALIDATION.PAYLOAD_TOO_LARGE',
      message: 'Request body is too large.',
      messageKey: 'common.payloadTooLarge',
      statusCode: HttpStatus.PAYLOAD_TOO_LARGE,
      ...(typeof limitBytes === 'number' ? { details: { limitBytes } } : {}),
    };
  }

  return {
    code: 'INTERNAL.UNEXPECTED_ERROR',
    message: 'An unexpected error occurred',
    messageKey: 'common.unexpected',
    statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
    logStack: error instanceof Error ? error.stack : String(error),
  };
}

function translateDetails(details: unknown, i18n: I18nMessageService): unknown {
  if (Array.isArray(details)) {
    return details.map((item) =>
      typeof item === 'string' ? i18n.translateText(item) : item,
    );
  }

  if (!isRecord(details) || !Array.isArray(details['messages'])) {
    return details;
  }

  return {
    ...details,
    messages: details['messages'].map((item) =>
      typeof item === 'string' ? i18n.translateText(item) : item,
    ),
  };
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly i18n: I18nMessageService,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.adapterHost;

    const http = host.switchToHttp();
    const request = http.getRequest<HttpRequestContext>();
    const response = http.getResponse<unknown>();
    const normalized = normalizeException(exception);
    const requestId = getRequestId(request);
    const message =
      normalized.messageKey === undefined
        ? this.i18n.translateText(normalized.message)
        : this.i18n.translate(
            normalized.messageKey,
            normalized.message,
            normalized.messageArgs,
          );
    const details = translateDetails(normalized.details, this.i18n);

    if (normalized.statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(
        {
          event: 'http_request_failed',
          requestId,
          method: request.method,
          path: getRequestPath(request),
          code: normalized.code,
        },
        normalized.logStack,
      );
    }

    const body: ApiErrorResponse = {
      success: false,
      error: {
        code: normalized.code,
        message,
        statusCode: normalized.statusCode,
        ...(details === undefined ? {} : { details }),
      },
      meta: {
        timestamp: new Date().toISOString(),
        path: getRequestPath(request),
        requestId,
      },
    };

    if (
      normalized.statusCode === HttpStatus.TOO_MANY_REQUESTS &&
      isRecord(normalized.details) &&
      'retryAfter' in normalized.details &&
      typeof normalized.details['retryAfter'] !== 'undefined'
    ) {
      httpAdapter.setHeader(
        response,
        'retry-after',
        String(normalized.details['retryAfter']),
      );
    }

    httpAdapter.reply(response, body, normalized.statusCode);
  }
}
