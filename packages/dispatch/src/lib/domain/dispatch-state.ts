import { createHash } from 'node:crypto';
import { ApplicationError, SHIPMENT_LABEL_QUEUE } from '@orca/shared';

export const DISPATCH_QUEUE = SHIPMENT_LABEL_QUEUE;
export const DISPATCH_JOB = 'dispatch_booking';
export type DispatchStep = 'CREATE' | 'VERIFY' | 'LABEL' | 'DONE' | 'EXHAUSTED';
export type CarrierResolution =
  | { kind: 'FOUND'; trackingNumber: string; chargedFeeVnd?: string }
  | { kind: 'ABSENT'; evidenceCode: string }
  | { kind: 'UNRESOLVED'; reason: string };
export interface BookingProgress {
  readonly step: DispatchStep;
  readonly candidateIndex: number;
  readonly retryCount: number;
  readonly active: boolean;
}
export function dispatchFailure(reason: string): ApplicationError {
  return new ApplicationError({
    category: reason === 'SHIPMENT_NOT_FOUND' ? 'NOT_FOUND' : 'BUSINESS_RULE',
    code: `DISPATCH.${reason}`,
    message: `Dispatch requires attention (${reason}).`,
    retryable: false,
  });
}
export function stableBookingReference(packingRecordId: string): string {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      packingRecordId,
    )
  )
    throw dispatchFailure('INVALID_PACKAGE');
  return `orca-${packingRecordId.toLowerCase()}`;
}
export function dispatchQueueJobId(
  tenantId: string,
  packageId: string,
  revision: number,
): string {
  if (!Number.isSafeInteger(revision) || revision < 1)
    throw dispatchFailure('INVALID_REVISION');
  return createHash('sha256')
    .update(JSON.stringify([tenantId, packageId, revision]))
    .digest('hex');
}
export function retryDelayMs(retryIndex: number, jitter: number): number {
  if (
    !Number.isInteger(retryIndex) ||
    retryIndex < 0 ||
    retryIndex > 2 ||
    !Number.isFinite(jitter) ||
    jitter < 0 ||
    jitter >= 1
  )
    throw dispatchFailure('INVALID_RETRY_POLICY');
  return 2000 * 2 ** retryIndex + Math.floor(jitter * 1000);
}
/**
 * Progressive backoff for verifying an uncertain booking by partner reference:
 * fast on the first check (2s when the carrier already reported ORDER_ID_EXIST,
 * 3s right after a create timeout), then 8s -> 15s -> 30s cap, with bounded
 * jitter to prevent thundering-herd retries when a carrier recovers.
 */
export function verificationDelayMs(
  verifyCount: number,
  reason?: string,
  jitter = 0,
): number {
  if (!Number.isFinite(jitter) || jitter < 0 || jitter >= 1)
    throw dispatchFailure('INVALID_RETRY_POLICY');
  const step =
    Number.isInteger(verifyCount) && verifyCount > 0 ? verifyCount : 0;
  const schedule = [3000, 8000, 15000, 30000] as const;
  const base =
    reason === 'DISPATCH.CARRIER_REFERENCE_EXISTS' && step === 0
      ? 2000
      : (schedule[Math.min(step, schedule.length - 1)] ?? 30000);
  if (jitter === 0) return base;
  if (base >= 30_000) return 30_000 - Math.floor(4500 * jitter);
  return Math.min(30_000, base + Math.floor(base * 0.2 * jitter));
}
/** Only verified absence may return an uncertain booking to CREATE. */
export function reconcileBooking(
  progress: BookingProgress,
  result: CarrierResolution,
): BookingProgress {
  if (progress.step !== 'VERIFY' || !progress.active)
    throw dispatchFailure('INVALID_VERIFICATION_STATE');
  if (result.kind === 'FOUND') {
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(result.trackingNumber))
      throw dispatchFailure('INVALID_TRACKING');
    return { ...progress, step: 'LABEL' };
  }
  if (result.kind === 'UNRESOLVED') return progress;
  if (!/^[A-Z0-9_.-]{1,100}$/.test(result.evidenceCode))
    throw dispatchFailure('ABSENCE_EVIDENCE_REQUIRED');
  return { ...progress, step: 'CREATE' };
}
export function advanceCandidate(
  progress: BookingProgress,
  candidateCount: number,
): BookingProgress {
  if (
    progress.step === 'VERIFY' ||
    progress.step === 'LABEL' ||
    progress.step === 'DONE'
  )
    throw dispatchFailure('UNCERTAIN_OR_CONFIRMED_BOOKING');
  const next = progress.candidateIndex + 1;
  return {
    step: next >= candidateCount ? 'EXHAUSTED' : 'CREATE',
    candidateIndex: next,
    retryCount: 0,
    active: next < candidateCount,
  };
}
