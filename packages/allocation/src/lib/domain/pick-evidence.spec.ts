import 'reflect-metadata';
import { newPickEvidence, pickEvidenceObject } from './pick-evidence';
const scope = {
  tenantId: 'seller',
  warehouseId: 'warehouse',
  lineId: 'line',
  actorId: '00000000-0000-4000-8000-000000000001',
};
const image = {
  contentType: 'image/png',
  fileSizeBytes: 68,
  sha256: 'a'.repeat(64),
};
describe('private pick evidence identities', () => {
  it('binds image metadata to exact seller, warehouse, pick line and uploader', () => {
    const object = newPickEvidence(scope, image);
    expect(pickEvidenceObject(object.objectKey, scope)).toEqual(object);
    for (const field of [
      'tenantId',
      'warehouseId',
      'lineId',
      'actorId',
    ] as const)
      expect(() =>
        pickEvidenceObject(object.objectKey, { ...scope, [field]: 'other' }),
      ).toThrow();
    expect(
      pickEvidenceObject(
        object.objectKey,
        { ...scope, actorId: 'manager' },
        false,
      ),
    ).toEqual(object);
  });
  it.each([
    { contentType: 'image/svg+xml' },
    { contentType: 'video/mp4' },
    { fileSizeBytes: 0 },
    { fileSizeBytes: 5242881 },
    { fileSizeBytes: 12.5 },
    { sha256: 'invented-reference' },
  ])('rejects invalid input %p', (patch) => {
    expect(() => newPickEvidence(scope, { ...image, ...patch })).toThrow();
  });
  it.each([
    'photo',
    'QA-TEST-01',
    'https://example.test/photo',
    '../photo.png',
  ])('rejects arbitrary references %s', (key) => {
    expect(() => pickEvidenceObject(key, scope)).toThrow();
  });
});
