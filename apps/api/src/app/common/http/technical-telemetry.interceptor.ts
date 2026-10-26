import {
  Injectable,
  HttpException,
  type NestInterceptor,
  type ExecutionContext,
  type CallHandler,
} from '@nestjs/common';
import { tap, type Observable } from 'rxjs';
import { PATH_METADATA } from '@nestjs/common/constants';
import type { AuthPrincipal } from '@orca/iam';
import { ReportLogService } from '@orca/platform';
import { ApplicationError } from '@orca/shared';
import { getRequestId, type HttpRequestContext } from './request-context';
import { CATEGORY_STATUS } from './http-exception.filter';

interface TelemetryRequest extends HttpRequestContext {
  user?: AuthPrincipal;
  route?: { path?: unknown };
  params?: Record<string, string>;
  query?: Record<string, unknown>;
  body?: unknown;
}
/** Records route/outcome and the requested warehouse UUID, never arbitrary request payloads. */
@Injectable()
export class TechnicalTelemetryInterceptor implements NestInterceptor {
  constructor(private readonly logs: ReportLogService) {}
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const request = context.switchToHttp().getRequest<TelemetryRequest>();
    const actor = request.user;
    const controllerPath: unknown = Reflect.getMetadata(
      PATH_METADATA,
      context.getClass(),
    );
    const methodPath: unknown = Reflect.getMetadata(
      PATH_METADATA,
      context.getHandler(),
    );
    if (
      !actor ||
      typeof controllerPath !== 'string' ||
      typeof methodPath !== 'string'
    )
      return next.handle();
    const route = `${controllerPath}/${methodPath}`.replace(/\/+/g, '/');
    // The report viewer's polling must not generate its own technical feed.
    if (route.includes('/reports/')) return next.handle();
    const started = performance.now();
    let recorded = false;
    const observe = (error?: unknown): void => {
      if (recorded) return;
      recorded = true;
      let status = context
        .switchToHttp()
        .getResponse<{ statusCode: number }>().statusCode;
      if (error instanceof HttpException) status = error.getStatus();
      else if (error instanceof ApplicationError)
        status = CATEGORY_STATUS[error.category];
      else if (error) status = 500;
      // This is an attempted resource scope, never an authorization grant or proof of a stock change.
      const body =
        typeof request.body === 'object' &&
        request.body !== null &&
        !Array.isArray(request.body)
          ? (request.body as Record<string, unknown>)
          : undefined;
      const warehouse =
        request.params?.['warehouseId'] ??
        request.query?.['warehouseId'] ??
        body?.['warehouseId'];
      const uuid =
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const requestId = getRequestId(request);
      void this.logs
        .observe({
          actorId: actor.userId,
          ownerScope: actor.actorScope,
          tenantId: actor.tenantId,
          warehouseId:
            typeof warehouse === 'string' && uuid.test(warehouse)
              ? warehouse.toLowerCase()
              : null,
          kind:
            request.method === 'POST' &&
            /\/(arrivals|arrival|scans|counts|inspections|confirm|stock)(\/|$)/.test(
              route,
            )
              ? 'SCAN'
              : 'API',
          route,
          method: request.method,
          outcome: error ? 'REJECTED' : 'ACCEPTED',
          statusCode: status,
          durationMs: Math.max(0, Math.round(performance.now() - started)),
          correlationId: /^[A-Za-z0-9_.:-]{1,80}$/.test(requestId)
            ? requestId
            : 'redacted',
          createdAt: new Date(),
        })
        .catch(() => undefined);
    };
    return next.handle().pipe(
      tap({
        next: () => observe(),
        error: (error: unknown) => observe(error),
      }),
    );
  }
}
