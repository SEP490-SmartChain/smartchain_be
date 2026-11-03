import 'reflect-metadata';

import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import type { ApiKeyPrincipal } from '../domain/api-key.types';
import type { ApiKeyAuthService } from '../services/api-key-auth.service';
import { ApiKeyGuard, ApiKeyRoute, type ApiKeyRequest } from './api-key.guard';

class TestRoutes {
  @ApiKeyRoute('catalog:write') syncProducts(): void {
    return;
  }
}

const principal: ApiKeyPrincipal = {
  apiKeyId: '00000000-0000-4000-8000-0000000000a1',
  tenantId: '00000000-0000-4000-8000-000000000002',
  scopes: ['catalog:write'],
};

function harness(headers: ApiKeyRequest['headers']) {
  const request: ApiKeyRequest = { headers };
  const apiKeys = {
    authenticate: jest.fn().mockResolvedValue(principal),
  };
  const context = {
    getHandler: () => TestRoutes.prototype.syncProducts,
    getClass: () => TestRoutes,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return {
    request,
    apiKeys,
    context,
    guard: new ApiKeyGuard(
      new Reflector(),
      apiKeys as unknown as ApiKeyAuthService,
    ),
  };
}

describe('ApiKeyGuard', () => {
  it('attaches the key identity after checking the scopes the route declares', async () => {
    const h = harness({ 'x-api-key': 'sck_key' });

    await expect(h.guard.canActivate(h.context)).resolves.toBe(true);

    expect(h.apiKeys.authenticate).toHaveBeenCalledWith('sck_key', [
      'catalog:write',
    ]);
    expect(h.request.apiClient).toEqual(principal);
  });

  it('rejects with AUTH.UNAUTHENTICATED when the X-Api-Key header is missing', async () => {
    const h = harness({ authorization: 'Bearer access-token' });

    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      code: 'AUTH.UNAUTHENTICATED',
    });
    expect(h.apiKeys.authenticate).not.toHaveBeenCalled();
  });

  it('rejects with AUTH.UNAUTHENTICATED when the X-Api-Key header is empty', async () => {
    const h = harness({ 'x-api-key': '' });

    await expect(h.guard.canActivate(h.context)).rejects.toMatchObject({
      code: 'AUTH.UNAUTHENTICATED',
    });
    expect(h.apiKeys.authenticate).not.toHaveBeenCalled();
  });
});
