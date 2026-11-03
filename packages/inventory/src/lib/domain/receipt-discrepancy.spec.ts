import 'reflect-metadata';
import { discrepancyPayload } from './receipt-discrepancy';
const id = '00000000-0000-4000-8000-000000000001';
const input = {
  operationKey: id,
  expectedVersion: 3,
  inboundLineId: id,
  discrepancyType: 'SHORT' as const,
  reason: 'Physical short',
};
describe('UC-40 immutable command identity', () => {
  it('normalizes identity/reason and excludes receipt revision from replay hash', () => {
    expect(discrepancyPayload(id, input).hash).toBe(
      discrepancyPayload(id.toUpperCase(), {
        ...input,
        expectedVersion: 99,
        reason: '  Physical short  ',
      }).hash,
    );
    expect(
      discrepancyPayload(id, { ...input, reason: 'Other facts' }).hash,
    ).not.toBe(discrepancyPayload(id, input).hash);
  });
  it.each([
    { operationKey: 'bad' },
    { expectedVersion: 0 },
    { expectedVersion: 2147483647 },
    { expectedVersion: 0.5 },
    { inboundLineId: 'bad' },
    { reason: '' },
    { reason: '\u0000' },
    { reason: 'x'.repeat(1001) },
    { discrepancyType: 'ACCEPTED' },
    { receivingRecordId: id },
  ])('rejects invalid input %j', (changed) => {
    expect(() =>
      discrepancyPayload(id, { ...input, ...changed } as typeof input),
    ).toThrow();
  });
  it('requires a physical lot for quality and a whole line for quantity', () => {
    expect(() =>
      discrepancyPayload(id, { ...input, discrepancyType: 'DAMAGED' }),
    ).toThrow();
    expect(
      discrepancyPayload(id, {
        ...input,
        discrepancyType: 'DAMAGED',
        receivingRecordId: id,
      }).receivingRecordId,
    ).toBe(id);
  });
});
