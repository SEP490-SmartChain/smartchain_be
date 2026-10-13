import 'reflect-metadata';
import { reviewPayload, type ReceiptReviewInput } from './receipt-review';
const asnId = '00000000-0000-4000-8000-000000000001';
const inspection = '00000000-0000-4000-8000-000000000002';
const discrepancy = '00000000-0000-4000-8000-000000000003';
const input: ReceiptReviewInput = {
  operationKey: asnId,
  expectedVersion: 4,
  decision: 'APPROVE',
  reason: ' Reviewed physical evidence ',
  inspectionIds: [inspection],
  discrepancyIds: [discrepancy],
};
describe('receipt review payload', () => {
  it('normalizes the reason and retains the exact evidence identity across retry revisions', () => {
    const first = reviewPayload(asnId, input);
    expect(first.reason).toBe('Reviewed physical evidence');
    expect(reviewPayload(asnId, { ...input, expectedVersion: 99 }).hash).toBe(
      first.hash,
    );
    expect(
      reviewPayload(asnId, { ...input, decision: 'RETURN' }).hash,
    ).not.toBe(first.hash);
  });
  it('allows explicitly counted zero without invented inspection evidence', () => {
    expect(
      reviewPayload(asnId, { ...input, inspectionIds: [] }).inspectionIds,
    ).toEqual([]);
  });
  it.each([
    { operationKey: 'bad' },
    { expectedVersion: 0 },
    { expectedVersion: 2147483647 },
    { reason: '' },
    { reason: ' '.repeat(3) },
    { reason: 'x'.repeat(1001) },
    { reason: 'bad\u0000reason' },
    { inspectionIds: [inspection, inspection] },
    { discrepancyIds: ['bad'] },
  ])('rejects invalid review input %j', (changes) => {
    expect(() => reviewPayload(asnId, { ...input, ...changes })).toThrow(
      expect.objectContaining({ code: 'INBOUND.REVIEW_INVALID' }),
    );
  });
  it('normalizes ordering and rejects duplicate UUIDs across letter case', () => {
    const second = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    expect(
      reviewPayload(asnId, { ...input, inspectionIds: [second, inspection] })
        .hash,
    ).toBe(
      reviewPayload(asnId, {
        ...input,
        inspectionIds: [inspection, second.toUpperCase()],
      }).hash,
    );
    expect(() =>
      reviewPayload(asnId, {
        ...input,
        inspectionIds: [second, second.toUpperCase()],
      }),
    ).toThrow();
  });
});
