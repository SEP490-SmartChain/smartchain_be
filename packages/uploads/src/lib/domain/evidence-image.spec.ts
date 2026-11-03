import 'reflect-metadata';
import { createHash } from 'node:crypto';

import {
  EVIDENCE_MAX_BYTES,
  validateEvidenceObject,
  verifyEvidenceBytes,
} from './evidence-image';
import type { EvidenceObject } from '../ports/evidence-storage.port';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6L9AAAAAASUVORK5CYII=',
  'base64',
);
const object: EvidenceObject = {
  objectKey: 'tenants/test/warehouses/test/receipts/test/evidence/test.png',
  contentType: 'image/png',
  fileSizeBytes: png.length,
  sha256: createHash('sha256').update(png).digest('hex'),
};

describe('Inbound image evidence', () => {
  it('accepts checksum-bound MP4 and WebM containers and rejects mislabeled images', () => {
    const mp4 = Buffer.from(
      '000000186674797069736f6d0000020069736f6d6d703432',
      'hex',
    );
    const webm = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
      Buffer.from('synthetic-webm-container'),
    ]);
    for (const [contentType, bytes] of [
      ['video/mp4', mp4],
      ['video/webm', webm],
    ] as const) {
      const media = {
        ...object,
        contentType,
        fileSizeBytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
      expect(() => verifyEvidenceBytes(media, bytes)).not.toThrow();
      expect(() =>
        verifyEvidenceBytes(
          { ...media, fileSizeBytes: png.length, sha256: object.sha256 },
          png,
        ),
      ).toThrow();
      expect(() =>
        validateEvidenceObject({ ...media, fileSizeBytes: 50 * 1024 * 1024 }),
      ).not.toThrow();
      expect(() =>
        validateEvidenceObject({
          ...media,
          fileSizeBytes: 50 * 1024 * 1024 + 1,
        }),
      ).toThrow();
    }
    const avif = Buffer.from(
      '000000186674797061766966000000006176696661766966',
      'hex',
    );
    expect(() =>
      verifyEvidenceBytes(
        {
          ...object,
          contentType: 'video/mp4',
          fileSizeBytes: avif.length,
          sha256: createHash('sha256').update(avif).digest('hex'),
        },
        avif,
      ),
    ).toThrow();
  });
  it('accepts the exact bytes of a PNG photo', () => {
    expect(() => verifyEvidenceBytes(object, png)).not.toThrow();
  });
  it.each([
    { fileSizeBytes: 0 },
    { fileSizeBytes: 11 },
    { fileSizeBytes: EVIDENCE_MAX_BYTES + 1 },
    { fileSizeBytes: 12.5 },
    { fileSizeBytes: Number.NaN },
    { sha256: '' },
    { sha256: 'a'.repeat(63) },
    { sha256: 'A'.repeat(64) },
    { objectKey: '' },
    { objectKey: 'a/../b' },
    { objectKey: 'a//b' },
    { objectKey: 'a/./b' },
    { objectKey: 'a'.repeat(1025) },
  ])('rejects invalid metadata %j', (changed) => {
    expect(() => validateEvidenceObject({ ...object, ...changed })).toThrow(
      expect.objectContaining({ code: 'UPLOAD.EVIDENCE_INVALID' }),
    );
  });
  it('accepts the maximum declared size but never accepts a mismatching object', () => {
    expect(() =>
      validateEvidenceObject({ ...object, fileSizeBytes: EVIDENCE_MAX_BYTES }),
    ).not.toThrow();
    expect(() =>
      verifyEvidenceBytes(
        { ...object, fileSizeBytes: EVIDENCE_MAX_BYTES },
        png,
      ),
    ).toThrow();
  });
  it('rejects mislabeled SVG even when size and checksum match', () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    expect(() =>
      verifyEvidenceBytes(
        {
          ...object,
          fileSizeBytes: svg.length,
          sha256: createHash('sha256').update(svg).digest('hex'),
        },
        svg,
      ),
    ).toThrow();
  });
  it('rejects an image changed after the upload intent', () => {
    const changed = Buffer.from(png);
    changed[20] = changed.readUInt8(20) ^ 1;
    expect(() => verifyEvidenceBytes(object, changed)).toThrow();
  });
  it('does not accept PNG bytes claimed as JPEG or WebP', () => {
    expect(() =>
      verifyEvidenceBytes({ ...object, contentType: 'image/jpeg' }, png),
    ).toThrow();
    expect(() =>
      verifyEvidenceBytes({ ...object, contentType: 'image/webp' }, png),
    ).toThrow();
  });
});
