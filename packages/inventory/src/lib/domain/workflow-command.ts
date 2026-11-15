import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { OrcaRlsContext } from '@orca/db';
import type { EvidenceObject, EvidenceStorage } from '@orca/shared';
import { ApplicationError } from '@orca/shared';
import { inventoryError } from './inventory-operation.errors';

const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export function canonicalWorkflow(value: unknown): string {
  if (value === null || typeof value !== 'object')
    return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value))
    return '[' + value.map(canonicalWorkflow).join(',') + ']';
  return (
    '{' +
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => JSON.stringify(k) + ':' + canonicalWorkflow(v))
      .join(',') +
    '}'
  );
}
export function assertWorkflowVersion(actual: number, expected: number): void {
  if (!Number.isSafeInteger(expected) || actual !== expected)
    throw inventoryError(
      'STALE_VERSION',
      'Reload the current workflow before continuing.',
    );
}
/** A stable UUID operation reference is required before any journal lookup happens. */
export function workflowOperationId(id: string): void {
  if (!UUID.test(id))
    throw inventoryError(
      'INVALID_OPERATION_KEY',
      'A stable UUID operation reference is required.',
    );
}
export function workflowQuantity(qty: number): void {
  if (!Number.isSafeInteger(qty) || qty <= 0 || qty > 1000000)
    throw inventoryError(
      'INVALID_QUANTITY',
      'A positive whole quantity up to 1,000,000 is required.',
    );
}
export function workflowReason(reason: string): void {
  if (
    typeof reason !== 'string' ||
    reason.trim().length < 3 ||
    reason.length > 1000
  )
    throw inventoryError('REASON_REQUIRED', 'A bounded reason is required.');
}
/** Authenticated, live roles are checked before every replay, not taken from a stored command. */
export async function workflowRole(
  tx: Prisma.TransactionClient,
  context: OrcaRlsContext,
  roles: readonly string[],
): Promise<void> {
  if (context.actorScope === 'TENANT' && !roles.includes('SELLER_OWNER'))
    throw inventoryError(
      'FORBIDDEN',
      'This workflow requires a warehouse actor.',
    );
  if (context.actorScope === 'SYSTEM')
    throw inventoryError('FORBIDDEN', 'A human workflow actor is required.');
  const [row] =
    context.actorScope === 'TENANT'
      ? await tx.$queryRaw<
          { allowed: boolean }[]
        >`SELECT public.orca_has_seller_role(ARRAY['SELLER_OWNER']) AND current_setting('app.current_tenant',true)=${context.tenantId} AND current_setting('app.seller_user',true)=${context.sellerUserId} AS allowed`
      : await tx.$queryRaw<
          { allowed: boolean }[]
        >`SELECT public.orca_has_platform_role(${[...roles]}::text[]) AND public.orca_warehouse_allowed(${context.warehouseId ?? null}::uuid) AND current_setting('app.platform_user',true)=${context.platformUserId} AS allowed`;
  if (
    !row?.allowed ||
    (context.actorScope === 'PLATFORM' && !context.warehouseId)
  )
    throw inventoryError(
      'FORBIDDEN',
      'Current role and assigned warehouse are required.',
    );
}
export async function workflowJournal<T, C extends { operationId: string }>(
  tx: Prisma.TransactionClient,
  context: OrcaRlsContext,
  tenantId: string,
  warehouseId: string,
  kind: string,
  input: C,
  work: () => Promise<T>,
): Promise<T> {
  if (!UUID.test(input.operationId) || context.actorScope === 'SYSTEM')
    throw inventoryError(
      'INVALID_OPERATION_KEY',
      'A stable UUID operation reference is required.',
    );
  const operationKey = `workflow:${input.operationId}`;
  const actorId =
    context.actorScope === 'TENANT'
      ? context.sellerUserId
      : context.platformUserId;
  const requestHash = createHash('sha256')
    .update(canonicalWorkflow({ kind, input, actorId, warehouseId, tenantId }))
    .digest('hex');
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId + ':' + operationKey},0))`;
  const prior = await tx.inventoryOperationRecord.findUnique({
    where: { tenantId_operationKey: { tenantId, operationKey } },
  });
  if (prior) {
    if (prior.requestHash !== requestHash || prior.warehouseId !== warehouseId)
      throw inventoryError(
        'IDEMPOTENCY_CONFLICT',
        'This operation reference has different immutable content.',
      );
    // Workflow records preserve the actor and immutable command as audit evidence.
    const saved = prior.result;
    if (
      !saved ||
      typeof saved !== 'object' ||
      Array.isArray(saved) ||
      !Object.hasOwn(saved, 'result')
    )
      throw inventoryError(
        'INVALID_REPLAY',
        'Stored workflow result is invalid.',
      );
    return saved['result'] as T;
  }
  const result = await work();
  await tx.inventoryOperationRecord.create({
    data: {
      tenantId,
      warehouseId,
      operationKey,
      requestHash,
      result: JSON.parse(
        JSON.stringify({ kind, actorId, command: input, result }),
      ) as Prisma.InputJsonValue,
    },
  });
  return result;
}
export type WorkflowEvidenceInput = Pick<
  EvidenceObject,
  'contentType' | 'fileSizeBytes' | 'sha256'
>;
export function workflowEvidenceObject(
  warehouseId: string,
  refId: string,
  actorId: string,
  evidence: WorkflowEvidenceInput,
): EvidenceObject {
  const extensions = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
  } as const;
  if (
    !UUID.test(refId) ||
    !UUID.test(warehouseId) ||
    !UUID.test(actorId) ||
    !Object.hasOwn(extensions, evidence.contentType) ||
    !Number.isSafeInteger(evidence.fileSizeBytes) ||
    evidence.fileSizeBytes < 12 ||
    evidence.fileSizeBytes > 5 * 1024 * 1024 ||
    !/^[a-f0-9]{64}$/.test(evidence.sha256)
  )
    throw inventoryError(
      'INVALID_EVIDENCE',
      'A private PNG, JPEG or WebP image and SHA-256 checksum are required.',
    );
  const extension = extensions[evidence.contentType as keyof typeof extensions];
  return {
    ...evidence,
    objectKey: `inventory-workflows/${warehouseId}/${refId}/${actorId}/${evidence.sha256}.${extension}`,
  };
}
export function workflowStorage(storage?: EvidenceStorage): EvidenceStorage {
  if (!storage)
    throw new ApplicationError({
      code: 'INVENTORY.EVIDENCE_UNAVAILABLE',
      category: 'DEPENDENCY_UNAVAILABLE',
      message: 'Private evidence storage is unavailable.',
      retryable: true,
    });
  return storage;
}
