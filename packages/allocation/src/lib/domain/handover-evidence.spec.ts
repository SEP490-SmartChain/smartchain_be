import 'reflect-metadata';
import {
  newHandoverEvidence,
  handoverEvidenceObject,
  manifestCode,
} from './handover-evidence';

const scope = {
  warehouseId: 'warehouse',
  manifestId: 'manifest',
  actorId: '00000000-0000-4000-8000-000000000001',
  membershipHash: 'b'.repeat(64),
};
const image = {
  contentType: 'image/png',
  fileSizeBytes: 68,
  sha256: 'a'.repeat(64),
};
describe('physical handover evidence', () => {
  it('binds the object to the warehouse, manifest, uploader and exact bytes', () => {
    const object = newHandoverEvidence(scope, image);
    expect(handoverEvidenceObject(object.objectKey, scope)).toEqual(object);
    for (const field of [
      'warehouseId',
      'manifestId',
      'actorId',
      'membershipHash',
    ] as const)
      expect(() =>
        handoverEvidenceObject(object.objectKey, {
          ...scope,
          [field]: 'other',
        }),
      ).toThrow();
    expect(
      handoverEvidenceObject(
        object.objectKey,
        { ...scope, actorId: 'reader' },
        false,
      ),
    ).toEqual(object);
  });
  it.each([
    { contentType: 'image/svg+xml' },
    { contentType: 'application/pdf' },
    { fileSizeBytes: 0 },
    { fileSizeBytes: 5242881 },
    { sha256: 'fake' },
  ])('rejects invalid evidence %p', (patch) => {
    expect(() => newHandoverEvidence(scope, { ...image, ...patch })).toThrow();
  });
  it.each([
    'QA-ACK',
    'carrier-ack/old/id',
    '../photo.png',
    'https://example.test/photo.png',
  ])('rejects a reference without a private verified object %s', (key) => {
    expect(() => handoverEvidenceObject(key, scope)).toThrow();
  });
  it('generates a readable server code using the Vietnam business date', () => {
    const code = manifestCode(new Date('2026-10-25T18:00:00Z'));
    expect(code).toMatch(/^BG-20261026-[A-F0-9]{12}$/);
    expect(manifestCode(new Date('2026-10-25T18:00:00Z'))).not.toBe(code);
  });
});
