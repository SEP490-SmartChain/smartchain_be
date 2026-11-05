import { createHash } from 'node:crypto';

export interface SanitizedQueueJob {
  readonly fingerprint: string;
  readonly kind: 'NORMALIZE' | 'ALLOCATE' | 'DISPATCH' | 'PICK_WAVE' | 'OTHER';
  readonly state: 'FAILED' | 'DLQ' | 'COMPLETED';
  readonly sourceId?: string;
  readonly tenantId?: string;
  readonly finishedAt?: string;
}
export interface OperationsQueueScan {
  readonly status: 'AVAILABLE' | 'PARTIAL';
  readonly queuesScanned: number;
  readonly jobs: readonly SanitizedQueueJob[];
}
export abstract class OperationsQueueReader {
  abstract scan(): Promise<OperationsQueueScan>;
}
export function sanitizeOperationsJob(
  queue: string,
  jobId: string,
  state: SanitizedQueueJob['state'],
  serializedData?: string | null,
  finishedOn?: string | null,
): SanitizedQueueJob {
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([queue, jobId]))
    .digest('hex');
  const base = queue.replace(/[.\-_](?:dlq|dead-letter|dead)$/i, '');
  const names: Record<string, SanitizedQueueJob['kind']> = {
    'q.order.normalize': 'NORMALIZE',
    'q.order.allocate': 'ALLOCATE',
    'q.shipment.label': 'DISPATCH',
    'q.pick.wave': 'PICK_WAVE',
  };
  const kind = names[base] ?? 'OTHER';
  const metadata = { fingerprint, kind, state };
  if (kind === 'OTHER' || !serializedData || serializedData.length > 65536)
    return metadata;
  let value: unknown;
  try {
    value = JSON.parse(serializedData);
  } catch {
    return metadata;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return metadata;
  const data = value as Record<string, unknown>;
  const valid = (id: unknown): id is string =>
    typeof id === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      id,
    );
  const sourceId =
    kind === 'PICK_WAVE'
      ? data.requestId
      : kind === 'DISPATCH'
        ? data.packageId
        : data.orderId;
  if (!valid(sourceId) || (kind !== 'PICK_WAVE' && !valid(data.tenantId)))
    return metadata;
  return {
    ...metadata,
    sourceId,
    ...(valid(data.tenantId) ? { tenantId: data.tenantId } : {}),
    ...(finishedOn &&
    /^\d{1,15}$/.test(finishedOn) &&
    Number(finishedOn) > 0 &&
    Number(finishedOn) <= 253402300799999
      ? { finishedAt: new Date(Number(finishedOn)).toISOString() }
      : {}),
  };
}
