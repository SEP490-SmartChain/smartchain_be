import 'reflect-metadata';
import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import {
  ApplicationError,
  type EvidenceStorage,
  type UploadRateLimiter,
} from '@orca/shared';

import { ClaimEvidenceTaskService } from './claim-evidence-task.service';

const warehouseId = '00001314-0000-4000-8000-000000000001';
const claimId = '00001314-0000-4000-8000-000000000002';
const evidenceId = '00001314-0000-4000-8000-000000000003';
const actorId = '00001314-0000-4000-8000-000000000004';
const sha256 = 'a'.repeat(64);
const context: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: actorId,
  warehouseId,
  action: 'claim_evidence_task.create',
};
const stored = {
  id: evidenceId,
  tenantId: '00001314-0000-4000-8000-000000000005',
  objectKey: `tenant/synthetic/claims/${claimId}/evidence/${evidenceId}/${sha256}`,
  contentType: 'image/png' as const,
  fileSizeBytes: 64,
  sha256,
  verifiedAt: null,
  version: 1,
  intentCreated: true,
  createdAt: '2026-11-07T00:00:00.000Z',
};
const upload = {
  expectedVersion: 1,
  evidenceId,
  contentType: 'image/png' as const,
  fileSizeBytes: 64,
  sha256,
};
const denied = () =>
  new ApplicationError({
    category: 'AUTHORIZATION',
    code: 'CLAIM.FORBIDDEN',
    message: 'Synthetic warehouse assignment revoked',
  });

function fixture() {
  const query = jest
    .fn<Promise<unknown>, unknown[]>()
    .mockResolvedValue([{ value: stored }]);
  const contexts: OrcaDatabaseContext[] = [];
  const db = {
    withOrcaActor: jest.fn(
      async (
        actorContext: OrcaDatabaseContext,
        work: (tx: unknown) => Promise<unknown>,
      ) => {
        contexts.push(actorContext);
        return work({ $queryRaw: query });
      },
    ),
  };
  const storage = {
    signUpload: jest.fn(async () => ({
      method: 'PUT' as const,
      uploadUrl: 'https://storage.example.test/private?signature=synthetic',
      expiresInSeconds: 900,
      headers: {
        'Content-Type': 'image/png',
        'x-amz-checksum-sha256': Buffer.from(sha256, 'hex').toString('base64'),
        'x-not-signed-by-contract': 'must-not-be-returned',
      },
    })),
    verify: jest.fn(async () => undefined),
  };
  const limiter = {
    consume: jest.fn(async () => ({ isAllowed: true, retryAfterSeconds: 0 })),
  };
  return {
    service: new ClaimEvidenceTaskService(
      db as unknown as PrismaService,
      storage as unknown as EvidenceStorage,
      limiter as unknown as UploadRateLimiter,
    ),
    query,
    contexts,
    storage,
    limiter,
  };
}

describe('Warehouse Manager claim evidence-task service', () => {
  it('returns only 50 allowlisted task rows and an exclusive nextAfter cursor', async () => {
    const f = fixture();
    const tasks = Array.from({ length: 51 }, (_, index) => ({
      claimId: `10001314-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      fulfillmentOrderId: claimId,
      sequenceNo: index + 1,
      incidentType: 'DAMAGED' as const,
      status: 'OPEN' as const,
      version: 1,
      canSubmitEvidence: true,
    }));
    f.query.mockResolvedValueOnce([{ value: tasks }]);

    const page = await f.service.list(
      {
        ...context,
        action: 'claim_evidence_task.read',
      },
      warehouseId,
    );

    expect(page.items).toHaveLength(50);
    expect(page.nextAfter).toBe(tasks[49]?.claimId);
    expect(Object.keys(page.items[0] ?? {}).sort()).toEqual(
      [
        'canSubmitEvidence',
        'claimId',
        'fulfillmentOrderId',
        'incidentType',
        'sequenceNo',
        'status',
        'version',
      ].sort(),
    );
  });

  it('authorizes before signing and returns only the two signed upload headers', async () => {
    const f = fixture();

    const result = await f.service.presign(
      claimId,
      warehouseId,
      upload,
      context,
    );

    expect(f.query).toHaveBeenCalledTimes(3);
    expect(f.storage.signUpload).toHaveBeenCalledTimes(1);
    expect(f.limiter.consume).toHaveBeenCalledWith(stored.tenantId, actorId);
    expect(result).toEqual({
      id: evidenceId,
      method: 'PUT',
      uploadUrl: 'https://storage.example.test/private?signature=synthetic',
      expiresInSeconds: 900,
      headers: {
        'Content-Type': 'image/png',
        'x-amz-checksum-sha256': Buffer.from(sha256, 'hex').toString('base64'),
      },
    });
  });

  it('does not create an upload intent when the limiter denies and returns retryAfter', async () => {
    const f = fixture();
    f.limiter.consume.mockResolvedValueOnce({
      isAllowed: false,
      retryAfterSeconds: 37,
    });

    await expect(
      f.service.presign(claimId, warehouseId, upload, context),
    ).rejects.toMatchObject({
      code: 'CLAIM.EVIDENCE_RATE_LIMITED',
      category: 'RATE_LIMIT',
      details: { retryAfter: 37 },
    });

    expect(f.query).toHaveBeenCalledTimes(1);
    expect(f.storage.signUpload).not.toHaveBeenCalled();
  });

  it('does not create an upload intent when the limiter errors', async () => {
    const f = fixture();
    f.limiter.consume.mockRejectedValueOnce(
      new Error('synthetic Redis failure'),
    );

    await expect(
      f.service.presign(claimId, warehouseId, upload, context),
    ).rejects.toMatchObject({
      code: 'CLAIM.EVIDENCE_RATE_LIMITER_UNAVAILABLE',
      category: 'DEPENDENCY_UNAVAILABLE',
    });

    expect(f.query).toHaveBeenCalledTimes(1);
    expect(f.storage.signUpload).not.toHaveBeenCalled();
  });

  it('does not touch the limiter or storage if initial live scope check fails', async () => {
    const f = fixture();
    f.query.mockRejectedValueOnce(denied());

    await expect(
      f.service.presign(claimId, warehouseId, upload, context),
    ).rejects.toMatchObject({ code: 'CLAIM.FORBIDDEN' });

    expect(f.limiter.consume).not.toHaveBeenCalled();
    expect(f.storage.signUpload).not.toHaveBeenCalled();
  });

  it('does not disclose a signed URL if assignment is revoked during presigning', async () => {
    const f = fixture();
    f.query
      .mockResolvedValueOnce([{ value: stored }])
      .mockResolvedValueOnce([{ value: stored }])
      .mockRejectedValueOnce(denied());

    await expect(
      f.service.presign(claimId, warehouseId, upload, context),
    ).rejects.toMatchObject({ code: 'CLAIM.FORBIDDEN' });

    expect(f.storage.signUpload).toHaveBeenCalledTimes(1);
    expect(f.query).toHaveBeenCalledTimes(4);
    expect(f.query.mock.calls[3]?.[0]).toEqual(
      expect.objectContaining({
        sql: expect.stringContaining('orca_claim_evidence_task_cancel_presign'),
      }),
    );
  });

  it('rejects signer output that does not bind the expected checksum headers', async () => {
    const f = fixture();
    f.storage.signUpload.mockResolvedValueOnce({
      method: 'PUT',
      uploadUrl: 'https://storage.example.test/private?signature=synthetic',
      expiresInSeconds: 900,
      headers: { 'Content-Type': 'image/png' },
    } as unknown as Awaited<ReturnType<typeof f.storage.signUpload>>);

    await expect(
      f.service.presign(claimId, warehouseId, upload, context),
    ).rejects.toMatchObject({ code: 'UPLOAD.STORAGE_UNAVAILABLE' });

    expect(f.query).toHaveBeenCalledTimes(3);
  });

  it('cleans a new intent after signer failure and permits the same evidenceId to retry', async () => {
    const f = fixture();
    f.query
      .mockResolvedValueOnce([{ value: { tenantId: stored.tenantId } }])
      .mockResolvedValueOnce([{ value: stored }])
      .mockResolvedValueOnce([{ value: true }]);
    f.storage.signUpload.mockRejectedValueOnce(
      new ApplicationError({
        category: 'DEPENDENCY_UNAVAILABLE',
        code: 'UPLOAD.STORAGE_UNAVAILABLE',
        message: 'Synthetic signer failure',
        retryable: true,
      }),
    );

    await expect(
      f.service.presign(claimId, warehouseId, upload, context),
    ).rejects.toMatchObject({ code: 'UPLOAD.STORAGE_UNAVAILABLE' });
    expect(f.query).toHaveBeenCalledTimes(3);

    await expect(
      f.service.presign(claimId, warehouseId, upload, context),
    ).resolves.toMatchObject({ id: evidenceId });
    expect(f.query).toHaveBeenCalledTimes(6);
    expect(f.storage.signUpload).toHaveBeenCalledTimes(2);
  });

  it('keeps a successful concurrent presign confirmable when the creating signer fails', async () => {
    const f = fixture();
    let enteredSigner: () => void = () => undefined;
    const signerEntered = new Promise<void>((resolve) => {
      enteredSigner = resolve;
    });
    let failSigner: () => void = () => undefined;
    const pendingSignature = new Promise<never>((_, reject) => {
      failSigner = () => reject(new Error('Synthetic signer failure A'));
    });
    f.storage.signUpload.mockImplementationOnce(async () => {
      enteredSigner();
      return pendingSignature;
    });
    f.query
      .mockResolvedValueOnce([{ value: { tenantId: stored.tenantId } }])
      .mockResolvedValueOnce([{ value: stored }])
      .mockResolvedValueOnce([{ value: { tenantId: stored.tenantId } }])
      .mockResolvedValueOnce([{ value: { ...stored, intentCreated: false } }])
      .mockResolvedValueOnce([{ value: stored }])
      // The DB's atomic issuance guard refuses cleanup after B's CHECK_UPLOAD.
      .mockResolvedValueOnce([{ value: false }])
      .mockResolvedValueOnce([{ value: stored }])
      .mockResolvedValueOnce([
        {
          value: {
            ...stored,
            verifiedAt: '2026-11-07T01:00:00.000Z',
            version: 2,
          },
        },
      ]);
    const outcomeA = expect(
      f.service.presign(claimId, warehouseId, upload, context),
    ).rejects.toThrow('Synthetic signer failure A');
    try {
      await signerEntered;
      await expect(
        f.service.presign(claimId, warehouseId, upload, context),
      ).resolves.toMatchObject({
        id: evidenceId,
        uploadUrl: expect.any(String),
      });
      failSigner();
      await outcomeA;
      await expect(
        f.service.confirm(
          claimId,
          warehouseId,
          evidenceId,
          { expectedVersion: 1 },
          { ...context, action: 'claim_evidence_task.update' },
        ),
      ).resolves.toMatchObject({ id: evidenceId, version: 2 });
      expect(f.storage.verify).toHaveBeenCalledWith(stored);
      expect(f.query).toHaveBeenCalledTimes(8);
    } finally {
      failSigner();
      await outcomeA;
    }
  });

  it('verifies bytes, rechecks live scope, and returns the incremented version', async () => {
    const f = fixture();
    f.query.mockResolvedValueOnce([{ value: stored }]).mockResolvedValueOnce([
      {
        value: {
          ...stored,
          verifiedAt: '2026-11-07T01:00:00.000Z',
          version: 2,
        },
      },
    ]);

    const result = await f.service.confirm(
      claimId,
      warehouseId,
      evidenceId,
      { expectedVersion: 1 },
      { ...context, action: 'claim_evidence_task.update' },
    );

    expect(result).toEqual({
      id: evidenceId,
      verifiedAt: '2026-11-07T01:00:00.000Z',
      version: 2,
    });
    expect(f.storage.verify).toHaveBeenCalledWith(stored);
    expect(f.query).toHaveBeenCalledTimes(2);
  });

  it('replays a confirmed task evidence without re-verifying or bumping version', async () => {
    const f = fixture();
    f.query.mockResolvedValueOnce([
      {
        value: {
          ...stored,
          verifiedAt: '2026-11-07T01:00:00.000Z',
          version: 2,
        },
      },
    ]);

    await expect(
      f.service.confirm(
        claimId,
        warehouseId,
        evidenceId,
        { expectedVersion: 1 },
        { ...context, action: 'claim_evidence_task.update' },
      ),
    ).resolves.toEqual({
      id: evidenceId,
      verifiedAt: '2026-11-07T01:00:00.000Z',
      version: 2,
    });

    expect(f.storage.verify).not.toHaveBeenCalled();
    expect(f.query).toHaveBeenCalledTimes(1);
  });

  it('does not confirm after assignment is revoked while the object is verified', async () => {
    const f = fixture();
    f.query
      .mockResolvedValueOnce([{ value: stored }])
      .mockRejectedValueOnce(denied());

    await expect(
      f.service.confirm(
        claimId,
        warehouseId,
        evidenceId,
        { expectedVersion: 1 },
        { ...context, action: 'claim_evidence_task.update' },
      ),
    ).rejects.toMatchObject({ code: 'CLAIM.FORBIDDEN' });

    expect(f.storage.verify).toHaveBeenCalledTimes(1);
    expect(f.query).toHaveBeenCalledTimes(2);
  });

  it('maps SQL idempotency conflicts without exposing SQL details', async () => {
    const f = fixture();
    f.query.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Synthetic conflict', {
        code: 'P2010',
        clientVersion: 'synthetic',
        meta: { code: '23505', message: 'Unique constraint failed' },
      }),
    );

    await expect(
      f.service.presign(claimId, warehouseId, upload, context),
    ).rejects.toMatchObject({ code: 'CLAIM.IDEMPOTENCY_CONFLICT' });
    expect(f.storage.signUpload).not.toHaveBeenCalled();
  });
});
