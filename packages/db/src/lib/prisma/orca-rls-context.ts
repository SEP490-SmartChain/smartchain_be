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
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): boolean {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function validateOrcaRlsContext(ctx: OrcaRlsContext): void {
  const value: unknown = ctx;
  if (value === null || typeof value !== 'object') invalidContext();
  const context = value as Record<string, unknown>;
  const isTenant =
    context['actorScope'] === 'TENANT' &&
    isUuid(context['sellerUserId']) &&
    isUuid(context['tenantId']) &&
    context['platformUserId'] === undefined;
  const isPlatform =
    context['actorScope'] === 'PLATFORM' &&
    isUuid(context['platformUserId']) &&
    context['sellerUserId'] === undefined;
  const isSystem =
    context['actorScope'] === 'SYSTEM' &&
    typeof context['systemJob'] === 'string' &&
    context['systemJob'].trim().length > 0 &&
    context['sellerUserId'] === undefined &&
    context['platformUserId'] === undefined &&
    context['warehouseId'] === undefined;
  const hasValidOptionalIds =
    (context['tenantId'] === undefined || isUuid(context['tenantId'])) &&
    (context['warehouseId'] === undefined || isUuid(context['warehouseId']));
  const hasValidJob = isSystem
    ? context['jobId'] === undefined ||
      (typeof context['jobId'] === 'string' &&
        context['jobId'].trim().length > 0)
    : context['systemJob'] === undefined && context['jobId'] === undefined;
  if (
    !(isTenant || isPlatform || isSystem) ||
    !hasValidOptionalIds ||
    !hasValidJob
  ) {
    invalidContext();
  }
  if (
    typeof context['action'] !== 'string' ||
    !ACTION_PATTERN.test(context['action'])
  ) {
    invalidContext(
      'Invalid action. Action must match <resource>.<read|create|update|delete>.',
    );
  }
}

function invalidContext(
  message = 'A valid authenticated ORCA RLS context is required.',
): never {
  throw new ApplicationError({
    category: 'AUTHORIZATION',
    code: 'AUTH.INVALID_RLS_CONTEXT',
    message,
  });
}
