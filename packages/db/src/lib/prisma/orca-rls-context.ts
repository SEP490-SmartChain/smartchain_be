import { ApplicationError } from '@smartchain/shared';

export type OrcaRlsOperation = 'read' | 'create' | 'update' | 'delete';
export type OrcaRlsAction = `${string}.${OrcaRlsOperation}`;

export interface OrcaTenantRlsContext {
  readonly actorScope: 'TENANT';
  readonly sellerUserId: string;
  readonly platformUserId?: never;
  readonly tenantId: string;
  readonly warehouseId?: string;
  readonly action: OrcaRlsAction;
}

export interface OrcaPlatformRlsContext {
  readonly actorScope: 'PLATFORM';
  readonly platformUserId: string;
  readonly sellerUserId?: never;
  readonly tenantId?: string;
  readonly warehouseId?: string;
  readonly action: OrcaRlsAction;
}

export interface OrcaSystemRlsContext {
  readonly actorScope: 'SYSTEM';
  readonly systemJob: string;
  readonly jobId?: string;
  readonly tenantId?: string;
  readonly sellerUserId?: never;
  readonly platformUserId?: never;
  readonly warehouseId?: never;
  readonly action: OrcaRlsAction;
}

export type OrcaRlsContext =
  | OrcaTenantRlsContext
  | OrcaPlatformRlsContext
  | OrcaSystemRlsContext;

const ACTION_PATTERN = /^[a-z][a-z0-9_]*\.(read|create|update|delete)$/;

export function validateOrcaRlsContext(ctx: OrcaRlsContext): void {
  if (!ctx) {
    throw new ApplicationError({
      category: 'AUTHORIZATION',
      code: 'AUTH.INVALID_RLS_CONTEXT',
      message: 'ORCA RLS context is required.',
    });
  }

  if (
    ctx.actorScope !== 'TENANT' &&
    ctx.actorScope !== 'PLATFORM' &&
    ctx.actorScope !== 'SYSTEM'
  ) {
    throw new ApplicationError({
      category: 'AUTHORIZATION',
      code: 'AUTH.INVALID_RLS_CONTEXT',
      message: `Invalid actor scope "${String((ctx as { actorScope?: unknown }).actorScope)}". Must be TENANT, PLATFORM, or SYSTEM.`,
    });
  }

  if (ctx.actorScope === 'TENANT') {
    if (!ctx.sellerUserId || ctx.sellerUserId.trim().length === 0) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.INVALID_RLS_CONTEXT',
        message: 'sellerUserId is required when actorScope is TENANT.',
      });
    }
    if (!ctx.tenantId || ctx.tenantId.trim().length === 0) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.INVALID_RLS_CONTEXT',
        message: 'tenantId is required when actorScope is TENANT.',
      });
    }
    const dirtyPlatform = (ctx as unknown as { platformUserId?: string })
      .platformUserId;
    if (dirtyPlatform && dirtyPlatform.trim().length > 0) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.INVALID_RLS_CONTEXT',
        message:
          'platformUserId must not be present when actorScope is TENANT.',
      });
    }
  }

  if (ctx.actorScope === 'PLATFORM') {
    if (!ctx.platformUserId || ctx.platformUserId.trim().length === 0) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.INVALID_RLS_CONTEXT',
        message: 'platformUserId is required when actorScope is PLATFORM.',
      });
    }
    const dirtySeller = (ctx as unknown as { sellerUserId?: string })
      .sellerUserId;
    if (dirtySeller && dirtySeller.trim().length > 0) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.INVALID_RLS_CONTEXT',
        message:
          'sellerUserId must not be present when actorScope is PLATFORM.',
      });
    }
  }

  if (ctx.actorScope === 'SYSTEM') {
    if (!ctx.systemJob || ctx.systemJob.trim().length === 0) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.INVALID_RLS_CONTEXT',
        message: 'systemJob is required when actorScope is SYSTEM.',
      });
    }
    const dirtySeller = (ctx as unknown as { sellerUserId?: string })
      .sellerUserId;
    if (dirtySeller && dirtySeller.trim().length > 0) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.INVALID_RLS_CONTEXT',
        message: 'sellerUserId must not be present when actorScope is SYSTEM.',
      });
    }
    const dirtyPlatform = (ctx as unknown as { platformUserId?: string })
      .platformUserId;
    if (dirtyPlatform && dirtyPlatform.trim().length > 0) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.INVALID_RLS_CONTEXT',
        message:
          'platformUserId must not be present when actorScope is SYSTEM.',
      });
    }
    const dirtyWarehouse = (ctx as unknown as { warehouseId?: string })
      .warehouseId;
    if (dirtyWarehouse && dirtyWarehouse.trim().length > 0) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.INVALID_RLS_CONTEXT',
        message: 'warehouseId must not be present when actorScope is SYSTEM.',
      });
    }
  }

  if (
    !ctx.action ||
    typeof ctx.action !== 'string' ||
    !ACTION_PATTERN.test(ctx.action)
  ) {
    throw new ApplicationError({
      category: 'AUTHORIZATION',
      code: 'AUTH.INVALID_RLS_CONTEXT',
      message: `Invalid action "${String(ctx.action)}". Action must match <resource>.<read|create|update|delete>.`,
    });
  }
}
