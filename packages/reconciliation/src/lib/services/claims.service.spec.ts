import 'reflect-metadata';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import {
  ApplicationError,
  type EvidenceStorage,
  type UploadRateLimiter,
} from '@orca/shared';

import { ClaimsService } from './claims.service';
import { rethrowClaimError } from '../domain/claim-error';

const id = '00001314-0000-4000-8000-000000000001',
  photoId = '00001314-0000-4000-8000-000000000002';
const context: OrcaDatabaseContext = {
  actorScope: 'TENANT',
  tenantId: id,
  sellerUserId: id,
  action: 'claim_evidence.update',
};
const object = {
  id: photoId,
  objectKey: 'tenant/synthetic/claims/synthetic/evidence/synthetic',
  contentType: 'image/png',
  fileSizeBytes: 64,
  sha256: 'a'.repeat(64),
  verifiedAt: null,
};
function fixture() {
  const query = jest
    .fn<Promise<unknown>, unknown[]>()
    .mockResolvedValue([{ value: object }]);
  const db = {
    withOrcaActor: jest.fn(
      async (_context: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work({ $queryRaw: query }),
    ),
  };
  const storage = {
    signUpload: jest.fn(async () => ({
      method: 'PUT' as const,
      uploadUrl: 'https://storage.example.test/private?signature=synthetic',
      expiresInSeconds: 60,
      headers: {},
    })),
    verify: jest.fn(async () => undefined),
    signDownload: jest.fn(async () => ({
      downloadUrl: 'https://storage.example.test/private?signature=synthetic',
      expiresInSeconds: 60,
    })),
  };
  const limiter = {
    consume: jest.fn(async () => ({ isAllowed: true, retryAfterSeconds: 0 })),
  };
  const service = new ClaimsService(
    db as unknown as PrismaService,
    storage as EvidenceStorage,
    limiter as UploadRateLimiter,
  );
  return { service, query, storage, limiter };
}
const denied = () =>
  new ApplicationError({
    category: 'AUTHORIZATION',
    code: 'CLAIM.FORBIDDEN',
    message: 'Synthetic assignment revoked',
  });
describe('Claims private evidence authorization around I/O', () => {
  it('does not touch storage when the initial scope is denied', async () => {
    const f = fixture();
    f.query.mockRejectedValueOnce(denied());
    await expect(
      f.service.confirm(id, photoId, { expectedVersion: 1 }, context),
    ).rejects.toMatchObject({ code: 'CLAIM.FORBIDDEN' });
    expect(f.storage.verify).not.toHaveBeenCalled();
  });
  it('never confirms evidence when stored bytes fail verification', async () => {
    const f = fixture();
    f.storage.verify.mockRejectedValueOnce(
      new Error('Synthetic checksum failure'),
    );
    await expect(
      f.service.confirm(id, photoId, { expectedVersion: 1 }, context),
    ).rejects.toThrow('checksum');
    expect(f.query).toHaveBeenCalledTimes(1);
  });
  it('rechecks live scope after verifying bytes before recording confirmation', async () => {
    const f = fixture();
    f.query
      .mockResolvedValueOnce([{ value: object }])
      .mockRejectedValueOnce(denied());
    await expect(
      f.service.confirm(id, photoId, { expectedVersion: 1 }, context),
    ).rejects.toMatchObject({ code: 'CLAIM.FORBIDDEN' });
    expect(f.storage.verify).toHaveBeenCalledTimes(1);
    expect(f.query).toHaveBeenCalledTimes(2);
  });
  it('does not expose a signed download after assignment revocation during signing', async () => {
    const f = fixture();
    f.query
      .mockResolvedValueOnce([
        { value: { ...object, verifiedAt: '2026-10-31T00:00:00Z' } },
      ])
      .mockRejectedValueOnce(denied());
    await expect(
      f.service.download(id, photoId, {
        ...context,
        action: 'claim_evidence.read',
      }),
    ).rejects.toMatchObject({ code: 'CLAIM.FORBIDDEN' });
    expect(f.storage.signDownload).toHaveBeenCalledTimes(1);
  });
  it('replays an already confirmed immutable photo without storage writes', async () => {
    const f = fixture();
    f.query.mockResolvedValueOnce([
      { value: { ...object, verifiedAt: '2026-10-31T00:00:00Z' } },
    ]);
    expect(
      await f.service.confirm(id, photoId, { expectedVersion: 1 }, context),
    ).toEqual({ id: photoId, verifiedAt: '2026-10-31T00:00:00Z' });
    expect(f.storage.verify).not.toHaveBeenCalled();
  });
  it('maps an expired SQL upload intent to a stable application error before any storage call', async () => {
    const f = fixture();
    f.query.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Synthetic expired intent', {
        code: 'P2010',
        clientVersion: 'synthetic',
        meta: { code: '23514', message: 'ERROR: CLAIM.EVIDENCE_EXPIRED' },
      }),
    );
    await expect(
      f.service.confirm(id, photoId, { expectedVersion: 1 }, context),
    ).rejects.toMatchObject({
      code: 'CLAIM.EVIDENCE_EXPIRED',
      category: 'BUSINESS_RULE',
      messageKey: 'claim.EVIDENCE_EXPIRED',
    });
    expect(f.storage.verify).not.toHaveBeenCalled();
  });
  it('maps Prisma-redacted unique conflicts to a reviewable conflict', () => {
    const error = new Prisma.PrismaClientKnownRequestError(
      'Synthetic conflict',
      {
        code: 'P2010',
        clientVersion: 'synthetic',
        meta: { code: '23505', message: 'Unique constraint failed' },
      },
    );
    expect(() => rethrowClaimError(error)).toThrow(
      expect.objectContaining({
        category: 'CONFLICT',
        code: 'CLAIM.IDEMPOTENCY_CONFLICT',
      }),
    );
  });
});
