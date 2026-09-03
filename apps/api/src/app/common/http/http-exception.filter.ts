import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  type ValidationError,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { I18nValidationException } from 'nestjs-i18n';

import {
  ApplicationError,
  type ApplicationErrorCategory,
  type ApiErrorBody,
  type ApiErrorResponse,
} from '@smartchain/shared';

import {
  getRequestId,
  getRequestPath,
  type HttpRequestContext,
} from './request-context';

interface NormalizedException extends ApiErrorBody {
  logStack?: string;
}

const CATEGORY_STATUS: Record<ApplicationErrorCategory, number> = {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeApplicationError(
  error: ApplicationError,
): NormalizedException {
  const statusCode = CATEGORY_STATUS[error.category];
  return {
    code: error.code,
    message:
      statusCode >= HttpStatus.INTERNAL_SERVER_ERROR &&
      error.category === 'UNEXPECTED'
        ? 'An unexpected error occurred'
        : error.message,
    statusCode,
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

  return {
    code:
      typeof explicitCode === 'string'
        ? explicitCode
        : (STATUS_CODE[statusCode] ?? 'INTERNAL.UNEXPECTED_ERROR'),
    message,
    statusCode,
    ...(details === undefined ? {} : { details }),
    ...(error.stack === undefined ? {} : { logStack: error.stack }),
  };
}

function extractValidationMessages(errors: ValidationError[]): string[] {
  const messages: string[] = [];
  for (const error of errors) {
    if (error.constraints) {
      messages.push(...Object.values(error.constraints));
    }
    if (error.children && error.children.length > 0) {
      messages.push(...extractValidationMessages(error.children));
    }
  }
  return messages;
}

function normalizeException(error: unknown): NormalizedException {
  if (error instanceof ApplicationError) {
    return normalizeApplicationError(error);
  }

  if (error instanceof I18nValidationException) {
    return {
      code: 'VALIDATION.INVALID_REQUEST',
      message: 'Validation failed',
      statusCode: HttpStatus.BAD_REQUEST,
      details: { messages: extractValidationMessages(error.errors) },
    };
  }

  if (error instanceof HttpException) {
    return normalizeHttpException(error);
  }

  return {
    code: 'INTERNAL.UNEXPECTED_ERROR',
    message: 'An unexpected error occurred',
    statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
  };
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  constructor(private readonly adapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.adapterHost;
    const http = host.switchToHttp();
    const request = http.getRequest<HttpRequestContext>();
    const response = http.getResponse<unknown>();
    const normalized = normalizeException(exception);
    const requestId = getRequestId(request);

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
        message: normalized.message,
        statusCode: normalized.statusCode,
        ...(normalized.details === undefined
          ? {}
          : { details: normalized.details }),
      },
      meta: {
        timestamp: new Date().toISOString(),
        path: getRequestPath(request),
        requestId,
      },
    };

    httpAdapter.reply(response, body, normalized.statusCode);
  }
}
