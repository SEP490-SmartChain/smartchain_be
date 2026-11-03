import 'reflect-metadata';
import {
  inspectionPayload,
  validateInspectionDisposition,
  type ReceiptInspectionInput,
} from './receipt-inspection';
const id = '00000000-0000-4000-8000-000000000001';
const input: ReceiptInspectionInput = {
  operationKey: id,
  expectedVersion: 2,
  acceptedQty: 7,
  quarantinedQty: 0,
  rejectedQty: 0,
  reasonCode: 'NONE',
  reason: '',
  photoIds: [],
};
describe('UC-39 QC partition and durable command identity', () => {
  it('accepts a complete normal partition', () =>
    expect(() => validateInspectionDisposition(7, input, false)).not.toThrow());
  it.each([6, 8, 0])(
    'rejects a classification inconsistent with %i observed units',
    (qty) =>
      expect(() => validateInspectionDisposition(qty, input, false)).toThrow(
        expect.objectContaining({ code: 'INBOUND.QC_INVALID' }),
      ),
  );
  it('never accepts below-threshold or blocked lots', () =>
    expect(() => validateInspectionDisposition(7, input, true)).toThrow());
  it('allows all quarantine/rejection without accepting ineligible units', () =>
    expect(() =>
      validateInspectionDisposition(
        7,
        { ...input, acceptedQty: 0, quarantinedQty: 5, rejectedQty: 2 },
        true,
      ),
    ).not.toThrow());
  it.each([-1, 0.5, 1000001, Number.NaN, Infinity])(
    'rejects invalid quantity %s',
    (qty) =>
      expect(() =>
        inspectionPayload(id, id, { ...input, acceptedQty: qty }),
      ).toThrow(),
  );
  it('requires explained exceptions and verified-photo references for damage', () => {
    expect(() =>
      inspectionPayload(id, id, { ...input, quarantinedQty: 1 }),
    ).toThrow();
    expect(() =>
      inspectionPayload(id, id, {
        ...input,
        reasonCode: 'DAMAGED',
        reason: 'wet',
        quarantinedQty: 1,
      }),
    ).toThrow();
    expect(() =>
      inspectionPayload(id, id, {
        ...input,
        reasonCode: 'DAMAGED',
        reason: 'wet',
        quarantinedQty: 1,
        photoIds: [id],
      }),
    ).not.toThrow();
  });
  it('rejects duplicate, invalid, excessive photo references and control characters', () => {
    for (const changed of [
      { photoIds: [id, id] },
      { photoIds: ['bad'] },
      { photoIds: Array(11).fill(id) },
      { reason: '\u0000' },
    ])
      expect(() =>
        inspectionPayload(id, id, { ...input, ...changed }),
      ).toThrow();
  });
  it('normalizes photo order and reason whitespace; revision changes retain replay identity', () => {
    const second = '00000000-0000-4000-8000-000000000002';
    const original = inspectionPayload(id, id, {
      ...input,
      photoIds: [second, id],
      reason: ' note ',
    });
    expect(
      inspectionPayload(id, id, {
        ...input,
        expectedVersion: 20,
        photoIds: [id, second],
        reason: 'note',
      }).hash,
    ).toBe(original.hash);
    expect(
      inspectionPayload(id, id, { ...input, acceptedQty: 6 }).hash,
    ).not.toBe(inspectionPayload(id, id, input).hash);
  });
});
