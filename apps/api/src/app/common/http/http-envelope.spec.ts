import 'reflect-metadata';

import {
  BadRequestException,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { HttpAdapterHost, Reflector } from '@nestjs/core';
import { firstValueFrom, of } from 'rxjs';

import {
  ApplicationError,
  type ApiErrorResponse,
  type ApiSuccessResponse,
  i18nMessage,
} from '@smartchain/shared';

import { I18nMessageService } from '../i18n/i18n-message.service';
import { HttpExceptionFilter } from './http-exception.filter';
import { getRequestId, type HttpRequestContext } from './request-context';
import { RAW_RESPONSE_METADATA } from './raw-response.decorator';
import { TransformInterceptor } from './transform.interceptor';

interface TestData {
  value: string;
}

class TestController {}

function createExecutionContext(
  handler: () => unknown,
  requestId = 'test-request-id',
): ExecutionContext {
  const request: HttpRequestContext = {
    id: requestId,
    method: 'GET',
    originalUrl: '/api/test',
    url: '/api/test',
    headers: {},
  };

  return {
    getClass: () => TestController,
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: <T>() => request as T,
      getResponse: <T>() => ({}) as T,
      getNext: <T>() => undefined as T,
    }),
  } as unknown as ExecutionContext;
}

function createCallHandler<T>(value: T): CallHandler<T> {
  return { handle: () => of(value) };
}

interface FilterHarness {
  filter: HttpExceptionFilter;
  host: import('@nestjs/common').ArgumentsHost;
  i18n: I18nMessageService;
  reply: jest.Mock<void, [unknown, unknown, number]>;
}

function createFilterHarness(
  translations: Readonly<Record<string, string>> = {},
): FilterHarness {
  const reply = jest.fn<void, [unknown, unknown, number]>();
  const response = {};
  const request: HttpRequestContext = {
    id: 'error-request-id',
    method: 'POST',
    originalUrl: '/api/orders',
    url: '/api/orders',
    headers: {},
  };
  const adapterHost = {
    httpAdapter: { reply },
  } as unknown as HttpAdapterHost;
  const i18n = new I18nMessageService();
  jest
    .spyOn(i18n, 'translate')
    .mockImplementation((key, fallback) => translations[key] ?? fallback);
  const host = {
    switchToHttp: () => ({
      getRequest: <T>() => request as T,
      getResponse: <T>() => response as T,
      getNext: <T>() => undefined as T,
    }),
  } as import('@nestjs/common').ArgumentsHost;

  return {
    filter: new HttpExceptionFilter(adapterHost, i18n),
    host,
    i18n,
    reply,
  };
}

function repliedBody(harness: FilterHarness): ApiErrorResponse {
  const call = harness.reply.mock.calls[0];
  if (!call) {
    throw new Error('Expected the HTTP adapter to reply');
  }
  return call[1] as ApiErrorResponse;
}

describe('TransformInterceptor', () => {
  const interceptor = new TransformInterceptor<unknown>(new Reflector());

  it('wraps successful data with standard metadata', async () => {
    const handler = () => undefined;
    const result = (await firstValueFrom(
      interceptor.intercept(
        createExecutionContext(handler),
        createCallHandler<TestData>({ value: 'ok' }),
      ),
    )) as ApiSuccessResponse<TestData>;

    expect(result).toMatchObject({
      success: true,
      data: { value: 'ok' },
      meta: {
        path: '/api/test',
        requestId: 'test-request-id',
      },
    });
    expect(new Date(result.meta.timestamp).toISOString()).toBe(
      result.meta.timestamp,
    );
  });

  it('normalizes undefined success data to null', async () => {
    const result = (await firstValueFrom(
      interceptor.intercept(
        createExecutionContext(() => undefined),
        createCallHandler(undefined),
      ),
    )) as ApiSuccessResponse<null>;

    expect(result.data).toBeNull();
  });

  it('moves cursor-paginated data into meta.pagination and unwraps data to the item array', async () => {
    const handler = () => undefined;
    const paginated = {
      items: [{ value: 'a' }, { value: 'b' }],
      pagination: { limit: 20, hasNext: true, nextCursor: 'row-2' },
    };

    const result = (await firstValueFrom(
      interceptor.intercept(
        createExecutionContext(handler),
        createCallHandler(paginated),
      ),
    )) as ApiSuccessResponse<TestData[]>;

    expect(result.data).toEqual(paginated.items);
    expect(result.meta).toMatchObject({
      path: '/api/test',
      requestId: 'test-request-id',
      pagination: { limit: 20, hasNext: true, nextCursor: 'row-2' },
    });
  });

  it('does not treat a plain object with an items field as paginated data', async () => {
    const handler = () => undefined;
    const notPaginated = { items: ['a', 'b'] };

    const result = (await firstValueFrom(
      interceptor.intercept(
        createExecutionContext(handler),
        createCallHandler(notPaginated),
      ),
    )) as ApiSuccessResponse<typeof notPaginated>;

    expect(result.data).toEqual(notPaginated);
    expect(result.meta.pagination).toBeUndefined();
  });

  it('supports explicit raw-response routes', async () => {
    const handler = () => undefined;
    Reflect.defineMetadata(RAW_RESPONSE_METADATA, true, handler);

    const result = await firstValueFrom(
      interceptor.intercept(
        createExecutionContext(handler),
        createCallHandler<TestData>({ value: 'raw' }),
      ),
    );

    expect(result).toEqual({ value: 'raw' });
  });
});

describe('HttpExceptionFilter', () => {
  it('turns validation messages into stable error details', () => {
    const harness = createFilterHarness();

    harness.filter.catch(
      new BadRequestException({ message: ['name must be a string'] }),
      harness.host,
    );

    expect(harness.reply).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        success: false,
        error: {
          code: 'VALIDATION.INVALID_REQUEST',
          message: 'Validation failed',
          statusCode: 400,
          details: { messages: ['name must be a string'] },
        },
        meta: expect.objectContaining({
          path: '/api/orders',
          requestId: 'error-request-id',
        }),
      }),
      400,
    );
  });

  it('maps transport-agnostic application errors to HTTP', () => {
    const harness = createFilterHarness({
      'common.conflict': 'Yêu cầu đang xung đột với trạng thái hiện tại.',
    });

    harness.filter.catch(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'ORDER.ALREADY_ALLOCATED',
        message: 'Order has already been allocated',
        messageKey: 'common.conflict',
      }),
      harness.host,
    );

    expect(repliedBody(harness).error).toMatchObject({
      code: 'ORDER.ALREADY_ALLOCATED',
      message: 'Yêu cầu đang xung đột với trạng thái hiện tại.',
      statusCode: 409,
    });
    expect(harness.reply).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      409,
    );
  });

  it('translates validation markers in the summary and details', () => {
    const harness = createFilterHarness({
      'validation.failed': 'Dữ liệu không hợp lệ.',
      'validation.integer': 'Giá trị phải là số nguyên.',
    });

    harness.filter.catch(
      new BadRequestException({
        message: [i18nMessage('validation.integer')],
      }),
      harness.host,
    );

    expect(repliedBody(harness).error).toEqual({
      code: 'VALIDATION.INVALID_REQUEST',
      message: 'Dữ liệu không hợp lệ.',
      statusCode: 400,
      details: { messages: ['Giá trị phải là số nguyên.'] },
    });
  });

  it('does not expose unexpected exception details', () => {
    const harness = createFilterHarness();

    harness.filter.catch(
      new Error('database password must never leak'),
      harness.host,
    );

    const body = repliedBody(harness);
    expect(body.error).toEqual({
      code: 'INTERNAL.UNEXPECTED_ERROR',
      message: 'An unexpected error occurred',
      statusCode: 500,
    });
    expect(JSON.stringify(body)).not.toContain('database password');
  });
});

describe('getRequestId', () => {
  it('returns request.id when already present and does not overwrite', () => {
    const request: HttpRequestContext = {
      id: 'existing-id-123',
      method: 'GET',
      url: '/test',
      headers: { 'x-request-id': 'different-header-id' },
    };
    expect(getRequestId(request)).toBe('existing-id-123');
    expect(request.id).toBe('existing-id-123');
  });

  it('uses valid x-request-id header and caches to request.id', () => {
    const request: HttpRequestContext = {
      method: 'GET',
      url: '/test',
      headers: { 'x-request-id': 'custom-req-id-456' },
    };
    const resolved = getRequestId(request);
    expect(resolved).toBe('custom-req-id-456');
    expect(request.id).toBe('custom-req-id-456');
  });

  it('generates random UUID and caches to request.id when header is missing or malformed', () => {
    const request: HttpRequestContext = {
      method: 'GET',
      url: '/test',
      headers: { 'x-request-id': 'invalid\r\nid' },
    };
    const resolved = getRequestId(request);
    expect(resolved).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(request.id).toBe(resolved);

    // Repeated call returns identical cached id
    expect(getRequestId(request)).toBe(resolved);
  });
});
