import {
  applyDecorators,
  createParamDecorator,
  Injectable,
  SetMetadata,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { unauthenticated } from '../domain/auth.errors';
import type { ApiKeyPrincipal, ApiKeyScope } from '../domain/api-key.types';
import { ApiKeyAuthService } from '../services/api-key-auth.service';

export const API_KEY_ROUTE = 'iam.apiKeyScopes';
export const API_KEY_HEADER = 'x-api-key';

export interface ApiKeyRequest {
  headers: Record<string, string | string[] | undefined>;
  apiClient?: ApiKeyPrincipal;
}

@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly apiKeys: ApiKeyAuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const scopes =
      this.reflector.getAllAndOverride<readonly ApiKeyScope[]>(API_KEY_ROUTE, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    const request = context.switchToHttp().getRequest<ApiKeyRequest>();
    const rawKey = request.headers[API_KEY_HEADER];
    if (typeof rawKey !== 'string' || rawKey.length === 0)
      throw unauthenticated();
    request.apiClient = await this.apiKeys.authenticate(rawKey, scopes);
    return true;
  }
}

/**
 * Route dành cho hệ thống ngoài xác thực bằng header `X-Api-Key` thay vì JWT.
 * Metadata (để `AuthGuard` global bỏ qua JWT) và `ApiKeyGuard` luôn được gắn
 * cùng nhau, nên không thể có route bỏ JWT mà quên kiểm tra API key.
 */
export function ApiKeyRoute(
  ...scopes: ApiKeyScope[]
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    SetMetadata(API_KEY_ROUTE, scopes),
    UseGuards(ApiKeyGuard),
  );
}

export const CurrentApiClient = createParamDecorator(
  (_data: unknown, context: ExecutionContext): ApiKeyPrincipal => {
    const client = context.switchToHttp().getRequest<ApiKeyRequest>().apiClient;
    if (!client) throw unauthenticated();
    return client;
  },
);
