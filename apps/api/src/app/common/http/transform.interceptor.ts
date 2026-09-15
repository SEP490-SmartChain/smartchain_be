import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  StreamableFile,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { map, type Observable } from 'rxjs';

import type {
  ApiSuccessResponse,
  CursorPaginatedData,
  CursorPaginationMeta,
} from '@smartchain/shared';

import {
  getRequestId,
  getRequestPath,
  type HttpRequestContext,
} from './request-context';
import { RAW_RESPONSE_METADATA } from './raw-response.decorator';

function isCursorPaginationMeta(value: unknown): value is CursorPaginationMeta {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate['limit'] === 'number' &&
    typeof candidate['hasNext'] === 'boolean' &&
    (typeof candidate['nextCursor'] === 'string' ||
      candidate['nextCursor'] === null)
  );
}

/**
 * Nhận diện payload dạng `CursorPaginatedData` để tách `pagination` ra
 * `meta.pagination` theo CODE-CONVENTIONS.md mục 7.1 — `data` chỉ chứa
 * payload nghiệp vụ. Kiểm tra đủ chặt (cả `items` và cấu trúc `pagination`)
 * để không đụng nhầm một object nghiệp vụ tình cờ có field `items`.
 */
function isCursorPaginatedData(
  value: unknown,
): value is CursorPaginatedData<unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    Array.isArray(candidate['items']) &&
    isCursorPaginationMeta(candidate['pagination'])
  );
}

@Injectable()
export class TransformInterceptor<T>
  implements NestInterceptor<T, ApiSuccessResponse<unknown> | T>
{
  constructor(private readonly reflector: Reflector) {}

  intercept(
    context: ExecutionContext,
    next: CallHandler<T>,
  ): Observable<ApiSuccessResponse<unknown> | T> {
    const isRawResponse = this.reflector.getAllAndOverride<boolean>(
      RAW_RESPONSE_METADATA,
      [context.getHandler(), context.getClass()],
    );

    if (isRawResponse) {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest<HttpRequestContext>();

    return next.handle().pipe(
      map((data) => {
        if (data instanceof StreamableFile) {
          return data;
        }

        const baseMeta = {
          timestamp: new Date().toISOString(),
          path: getRequestPath(request),
          requestId: getRequestId(request),
        };

        if (isCursorPaginatedData(data)) {
          return {
            success: true,
            data: data.items,
            meta: { ...baseMeta, pagination: data.pagination },
          };
        }

        return {
          success: true,
          data: data ?? null,
          meta: baseMeta,
        };
      }),
    );
  }
}
