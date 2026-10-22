import {
  applyDecorators,
  Injectable,
  SetMetadata,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import type { OrcaDatabaseAction } from '@orca/db';

import { forbidden, unauthenticated } from '../domain/auth.errors';
import { decideOrcaDatabaseAction } from '../domain/orca-database-access';
import { AuthenticatedOnly, type AuthRequest } from './auth.guard';

const ORCA_DATABASE_ACTIONS = 'iam.orcaDatabaseActions';
const ORCA_WAREHOUSE_QUERY = 'iam.orcaWarehouseQuery';
/** Explicit operational endpoints may use warehouseId as a scoped query filter. */
export const WarehouseQueryScope = () =>
  SetMetadata(ORCA_WAREHOUSE_QUERY, true);

/** Explicitly migrated resource routes only; other session routes keep their gates. */
@Injectable()
export class OrcaActionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const actions =
      this.reflector.getAllAndOverride<readonly OrcaDatabaseAction[]>(
        ORCA_DATABASE_ACTIONS,
        [context.getHandler(), context.getClass()],
      ) ?? [];
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const user = request.user;
    if (!user) throw unauthenticated();
    const tenantId = request.params?.['tenantId'];
    const queryScope =
      this.reflector.getAllAndOverride<boolean>(ORCA_WAREHOUSE_QUERY, [
        context.getHandler(),
        context.getClass(),
      ]) === true;
    const queryWarehouse = (
      request as AuthRequest & { query?: Record<string, unknown> }
    ).query?.['warehouseId'];
    const warehouseId =
      request.params?.['warehouseId'] ??
      (queryScope && typeof queryWarehouse === 'string'
        ? queryWarehouse
        : undefined);
    const resource = {
      ...(tenantId === undefined ? {} : { tenantId }),
      ...(warehouseId === undefined ? {} : { warehouseId }),
    };
    if (
      !actions.some(
        (action) => decideOrcaDatabaseAction(user, action, resource).allowed,
      )
    )
      throw forbidden();
    return true;
  }
}

/** Global JWT authentication runs first; this guard then checks resource grants. */
export function RequireOrcaAction(
  ...actions: OrcaDatabaseAction[]
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    AuthenticatedOnly(),
    SetMetadata(ORCA_DATABASE_ACTIONS, actions),
    UseGuards(OrcaActionGuard),
  );
}
