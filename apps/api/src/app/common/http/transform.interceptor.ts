import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
  StreamableFile,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { map, type Observable } from 'rxjs';

import type { ApiSuccessResponse } from '@smartchain/shared';

import {
  getRequestId,
  getRequestPath,
  type HttpRequestContext,
} from './request-context';
import { RAW_RESPONSE_METADATA } from './raw-response.decorator';

@Injectable()
export class TransformInterceptor<T>
  implements NestInterceptor<T, ApiSuccessResponse<T | null> | T>
{
  constructor(private readonly reflector: Reflector) {}

  intercept(
    context: ExecutionContext,
    next: CallHandler<T>,
  ): Observable<ApiSuccessResponse<T | null> | T> {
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

        return {
          success: true,
          data: data ?? null,
          meta: {
            timestamp: new Date().toISOString(),
            path: getRequestPath(request),
            requestId: getRequestId(request),
          },
        };
      }),
    );
  }
}
