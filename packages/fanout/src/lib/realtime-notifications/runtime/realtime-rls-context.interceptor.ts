import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import type { AuthRequest } from '@orca/iam';
import { Observable } from 'rxjs';

import {
  realtimeDbScopeFromPrincipal,
  runWithRealtimeDbScope,
} from './prisma-realtime-notification.persistence';

interface RequestWithUrl extends AuthRequest {
  readonly originalUrl?: string;
  readonly url?: string;
}

function isNotificationRoute(request: RequestWithUrl): boolean {
  const path = request.originalUrl ?? request.url ?? '';
  return (
    path.startsWith('/v1/notifications') ||
    path.startsWith('/api/v1/notifications')
  );
}

/**
 * Binds `AsyncLocalStorage<RealtimeDbScope>` from the authenticated `AuthPrincipal`
 * so downstream `PrismaRealtimeNotificationPersistence` queries run inside the
 * matching PostgreSQL RLS session variables for both REST calls and long-lived SSE
 * streams.
 */
@Injectable()
export class RealtimeRlsContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    const request = context.switchToHttp().getRequest<RequestWithUrl>();
    if (!request || !isNotificationRoute(request) || !request.user) {
      return next.handle();
    }
    const action =
      (request as RequestWithUrl & { method?: string }).method === 'POST'
        ? 'in_app_notification.update'
        : 'in_app_notification.read';
    const scope = realtimeDbScopeFromPrincipal(request.user, action);
    if (!scope) {
      return next.handle();
    }

    return new Observable((subscriber) =>
      runWithRealtimeDbScope(scope, () => {
        const sub = next.handle().subscribe({
          next: (value) => subscriber.next(value),
          error: (err: unknown) => subscriber.error(err),
          complete: () => subscriber.complete(),
        });
        return () => sub.unsubscribe();
      }),
    );
  }
}
