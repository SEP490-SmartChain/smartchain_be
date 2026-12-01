import {
  advanceCandidate,
  dispatchQueueJobId,
  reconcileBooking,
  retryDelayMs,
  stableBookingReference,
  verificationDelayMs,
} from './dispatch-state';

describe('Dispatch safety state', () => {
  const verifying = {
    step: 'VERIFY' as const,
    candidateIndex: 0,
    retryCount: 0,
    active: true,
  };
  it('keeps the active slot and cannot fallback when lookup is unresolved', () => {
    expect(
      reconcileBooking(verifying, {
        kind: 'UNRESOLVED',
        reason: 'LOOKUP_UNAVAILABLE',
      }),
    ).toEqual(verifying);
    expect(() => advanceCandidate(verifying, 3)).toThrow(
      'UNCERTAIN_OR_CONFIRMED_BOOKING',
    );
  });
  it('recovers the same tracking into LABEL without another create', () => {
    expect(
      reconcileBooking(verifying, { kind: 'FOUND', trackingNumber: 'TEST123' }),
    ).toEqual({ ...verifying, step: 'LABEL' });
  });
  it('allows CREATE only after machine-readable absence evidence', () => {
    expect(
      reconcileBooking(verifying, {
        kind: 'ABSENT',
        evidenceCode: 'TEST.PROVIDER_ABSENT',
      }).step,
    ).toBe('CREATE');
    expect(() =>
      reconcileBooking(verifying, { kind: 'ABSENT', evidenceCode: '' }),
    ).toThrow('ABSENCE_EVIDENCE_REQUIRED');
  });
  it('exhausts only a safe failed creation, never a confirmed label', () => {
    expect(advanceCandidate({ ...verifying, step: 'CREATE' }, 1)).toEqual({
      step: 'EXHAUSTED',
      candidateIndex: 1,
      retryCount: 0,
      active: false,
    });
    expect(() => advanceCandidate({ ...verifying, step: 'LABEL' }, 3)).toThrow(
      'UNCERTAIN_OR_CONFIRMED_BOOKING',
    );
  });
  it('uses a stable globally scoped reference and BullMQ-safe deterministic job ID', () => {
    const id = '00004000-0000-4000-8000-000000000001';
    expect(stableBookingReference(id.toUpperCase())).toBe(
      stableBookingReference(id),
    );
    const job = dispatchQueueJobId('tenant-a', id, 1);
    expect(job).toMatch(/^[a-f0-9]{64}$/);
    expect(job).not.toBe(dispatchQueueJobId('tenant-b', id, 1));
    expect(job).not.toBe(dispatchQueueJobId('tenant-a', id, 2));
  });
  it('applies bounded 2/4/8 second backoff with jitter and rejects invalid retry indexes', () => {
    expect([0, 1, 2].map((i) => retryDelayMs(i, 0.5))).toEqual([
      2500, 4500, 8500,
    ]);
    expect(() => retryDelayMs(3, 0)).toThrow('INVALID_RETRY_POLICY');
  });
  it('uses short progressive verification delays capped at 30s with bounded jitter', () => {
    expect(verificationDelayMs(0, 'DISPATCH.CARRIER_REFERENCE_EXISTS')).toBe(
      2000,
    );
    expect([0, 1, 2, 3, 4].map((step) => verificationDelayMs(step))).toEqual([
      3000, 8000, 15000, 30000, 30000,
    ]);
    expect(
      verificationDelayMs(0, 'DISPATCH.CARRIER_REFERENCE_EXISTS', 0.5),
    ).toBe(2200);
    expect(verificationDelayMs(1, undefined, 0.5)).toBe(8800);
    expect(verificationDelayMs(3, undefined, 0.5)).toBe(27750);
    expect(() => verificationDelayMs(0, undefined, 1)).toThrow(
      'INVALID_RETRY_POLICY',
    );
  });
});
