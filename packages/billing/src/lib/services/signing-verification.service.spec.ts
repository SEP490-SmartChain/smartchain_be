import type { ContractSigningRequest } from '@prisma/client';

import { PrismaService } from '@orca/db';
import { PrivateArtifactStorage } from '@orca/uploads';

import { commercialError } from '../domain/commercial.errors';
import { canonicalJson, sha256 } from '../domain/commercial.rules';
import { SignNowPort, type SigningDocument } from '../ports/signnow.port';
import { SigningVerificationService } from './signing-verification.service';

const tenantId = '00000000-0000-4000-8000-000000000001';
const contractId = '00000000-0000-4000-8000-000000000002';
const userId = '00000000-0000-4000-8000-000000000003';
const documentId = 'a'.repeat(40);
const roleId = 'b'.repeat(40);
const inviteId = 'c'.repeat(40);
const signerEmail = 'owner@example.test';
const templatePdf = Buffer.from('%PDF-template');
const snapshot = {
  templateHash: sha256(templatePdf),
  providerOwnerEmail: 'sender@example.test',
  compositionMode: 'EXISTING_FIELDS',
  values: { monthly_fee_vnd: '4000000' },
};

describe('durable signNow orchestration', () => {
  let row: ContractSigningRequest;
  let document: SigningDocument;
  let roles: string[];
  let provider: {
    environment: jest.Mock;
    download: jest.Mock;
    copyTemplate: jest.Mock;
    prefill: jest.Mock;
    getDocument: jest.Mock;
    createInvite: jest.Mock;
    history: jest.Mock;
  };
  let storage: { putImmutable: jest.Mock };
  let accepted: jest.Mock;
  let updateContract: jest.Mock;
  let service: SigningVerificationService;
  let agreementActive: boolean;
  beforeEach(() => {
    row = {
      id: userId,
      tenantId,
      contractId,
      createdByUserId: userId,
      operationKey: userId,
      snapshot,
      snapshotHash: sha256(canonicalJson(snapshot)),
      signerEmail,
      signerRole: 'Role 1',
      providerEnvironment: 'https://api-eval.signnow.com',
      templateId: 'f'.repeat(40),
      documentId: null,
      inviteId: null,
      stage: 'COPY',
      status: 'PREPARING',
      attemptStartedAt: null,
      leaseUntil: null,
      nextAttemptAt: new Date(),
      errorCode: null,
      originalPdfKey: null,
      originalPdfHash: null,
      signedPdfKey: null,
      signedPdfHash: null,
      historyKey: null,
      historyHash: null,
      acceptanceIp: '192.0.2.1',
      completedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    roles = ['SELLER_OWNER'];
    agreementActive = true;
    document = {
      id: documentId,
      name: `ORCA-${userId}`,
      originDocumentId: 'f'.repeat(40),
      ownerEmail: 'sender@example.test',
      pageCount: 16,
      roleId,
      roleName: 'Role 1',
      requiredSignatureFieldIds: ['d'.repeat(40)],
      fieldNames: ['monthly_fee_vnd'],
      texts: { monthly_fee_vnd: { value: '4000000', locked: true } },
      invites: [],
    };
    provider = {
      environment: jest.fn(() => row.providerEnvironment),
      download: jest.fn(async (_id: string, withHistory: boolean) =>
        withHistory ? Buffer.from('%PDF-signed-audit') : templatePdf,
      ),
      copyTemplate: jest.fn(async () => documentId),
      prefill: jest.fn(async () => undefined),
      getDocument: jest.fn(async () => document),
      createInvite: jest.fn(async () => {
        document = {
          ...document,
          invites: [
            { id: inviteId, email: signerEmail, roleId, status: 'pending' },
          ],
        };
        return inviteId;
      }),
      history: jest.fn(async () => [
        {
          id: 'e'.repeat(40),
          documentId,
          event: 'added_signature',
          created: 1791800000,
          email: signerEmail,
          fieldId: 'd'.repeat(40),
          ip: '192.0.2.1',
        },
      ]),
    };
    storage = {
      putImmutable: jest.fn(async (_key: string, bytes: Uint8Array) =>
        sha256(bytes),
      ),
    };
    accepted = jest.fn(async () => ({}));
    updateContract = jest.fn(async () => ({}));
    const tx = {
      $queryRaw: jest.fn(async () => []),
      tenant: {
        findUnique: jest.fn(async () => ({
          currentContractId: contractId,
          status: 'ACTIVE',
          deletedAt: null,
        })),
      },
      user: { findFirst: jest.fn(async () => ({ id: userId })) },
      userRole: {
        findMany: jest.fn(async () =>
          roles.map((code) => ({ role: { code } })),
        ),
      },
      commercialAgreement: {
        findFirst: jest.fn(async () =>
          agreementActive ? { id: userId } : null,
        ),
      },
      contractSigningRequest: {
        updateMany: jest.fn(
          async ({
            where,
            data,
          }: {
            where: { id: string; leaseUntil?: Date | null; status?: string };
            data: Partial<ContractSigningRequest>;
          }) => {
            if (
              where.id !== row.id ||
              (where.leaseUntil !== undefined &&
                where.leaseUntil?.getTime() !== row.leaseUntil?.getTime()) ||
              (where.status && where.status !== row.status)
            )
              return { count: 0 };
            row = { ...row, ...data };
            return { count: 1 };
          },
        ),
        findFirst: jest.fn(async () => row),
        findUnique: jest.fn(async () => row),
        update: jest.fn(
          async ({ data }: { data: Partial<ContractSigningRequest> }) => {
            row = { ...row, ...data };
            return row;
          },
        ),
      },
      sellerContract: {
        findUnique: jest.fn(async () => ({
          id: contractId,
          contractKind: 'STANDARD',
          status: 'DRAFT',
          agreementId: userId,
          agreementVersionRef: 'V1',
        })),
        update: updateContract,
      },
      contractAcceptance: { create: accepted },
    };
    const prisma = {
      withSystemJobContext: jest.fn(
        async (
          job: string,
          action: string,
          work: (transaction: typeof tx) => Promise<unknown>,
          options: { tenantId: string; jobId: string },
        ) => {
          expect(job).toBe('commercial_signing');
          expect(action).toBe('contract.update');
          expect(options).toEqual({ tenantId, jobId: contractId });
          return work(tx);
        },
      ),
    };
    service = new SigningVerificationService(
      prisma as unknown as PrismaService,
      provider as unknown as SignNowPort,
      storage as unknown as PrivateArtifactStorage,
    );
  });
  const ready = () => {
    row = {
      ...row,
      stage: 'VERIFY',
      status: 'IN_PROGRESS',
      documentId,
      inviteId,
    };
    document = {
      ...document,
      invites: [
        { id: inviteId, email: signerEmail, roleId, status: 'fulfilled' },
      ],
    };
  };

  it.each([
    { ownerStatus: 'canceled', adminStatus: 'pending', outcome: 'STOPPED' },
    { ownerStatus: 'canceled', adminStatus: 'fulfilled', outcome: 'CLOSED' },
  ])(
    'only clears a failed signing request after both invitations close ($outcome)',
    async ({ ownerStatus, adminStatus, outcome }) => {
      ready();
      row.status = 'FAILED';
      roles = [];
      const adminEmail = 'admin@example.test';
      const adminRoleId = '1'.repeat(40);
      row.snapshot = { ...snapshot, adminSignerEmail: adminEmail };
      row.snapshotHash = sha256(canonicalJson(row.snapshot));
      document = {
        ...document,
        adminRole: {
          id: adminRoleId,
          requiredSignatureFieldIds: ['2'.repeat(40)],
        },
        invites: [
          { id: inviteId, email: signerEmail, roleId, status: ownerStatus },
          {
            id: '3'.repeat(40),
            email: adminEmail,
            roleId: adminRoleId,
            status: adminStatus,
          },
        ],
      };

      await expect(
        service.reconcile(tenantId, contractId, documentId),
      ).resolves.toBe(outcome);
      expect(row.status).toBe(outcome === 'CLOSED' ? 'CANCELLED' : 'FAILED');
      expect(row.leaseUntil).toBeNull();
      expect(accepted).not.toHaveBeenCalled();
      expect(provider.createInvite).not.toHaveBeenCalled();
    },
  );

  it.each([
    { adminStatus: 'pending', hasAdminHistory: false, outcome: 'WAITING' },
    { adminStatus: 'fulfilled', hasAdminHistory: false, outcome: 'WAITING' },
    { adminStatus: 'fulfilled', hasAdminHistory: true, outcome: 'COMPLETED' },
  ])(
    'requires a fulfilled ORCA invitation and its own signature audit ($adminStatus, $hasAdminHistory)',
    async ({ adminStatus, hasAdminHistory, outcome }) => {
      ready();
      const adminEmail = 'admin@example.test';
      const adminRoleId = '1'.repeat(40);
      const adminFieldId = '2'.repeat(40);
      row.snapshot = { ...snapshot, adminSignerEmail: adminEmail };
      row.snapshotHash = sha256(canonicalJson(row.snapshot));
      document = {
        ...document,
        adminRole: {
          id: adminRoleId,
          requiredSignatureFieldIds: [adminFieldId],
        },
        invites: [
          ...document.invites,
          {
            id: '3'.repeat(40),
            email: adminEmail,
            roleId: adminRoleId,
            status: adminStatus,
          },
        ],
      };
      const history = await provider.history();
      provider.history.mockResolvedValue(
        hasAdminHistory
          ? [
              ...history,
              {
                id: '4'.repeat(40),
                documentId,
                event: 'added_signature',
                created: 1791800001,
                email: adminEmail,
                fieldId: adminFieldId,
                ip: null,
              },
            ]
          : history,
      );
      provider.history.mockClear();

      await expect(service.process(tenantId, contractId)).resolves.toBe(
        outcome,
      );

      expect(accepted).toHaveBeenCalledTimes(outcome === 'COMPLETED' ? 1 : 0);
      expect(updateContract).toHaveBeenCalledTimes(
        outcome === 'COMPLETED' ? 1 : 0,
      );
    },
  );

  it.each([undefined, '12000000'])(
    'requires matching rendered PDF data for new intents (%s)',
    async (renderedValue) => {
      row.snapshot = { ...snapshot, pdfTextSnapshot: true };
      row.snapshotHash = sha256(canonicalJson(row.snapshot));
      document = {
        ...document,
        texts: {
          monthly_fee_vnd: {
            value: '4000000',
            locked: true,
            ...(renderedValue === undefined ? {} : { renderedValue }),
          },
        },
      };
      await expect(service.process(tenantId, contractId)).resolves.toBe(
        'STOPPED',
      );
      expect(row).toMatchObject({
        status: 'FAILED',
        errorCode: 'COMMERCIAL.SIGNNOW_SNAPSHOT_MISMATCH',
      });
      expect(provider.createInvite).not.toHaveBeenCalled();
      expect(accepted).not.toHaveBeenCalled();
    },
  );
  it('prepares new intents with a matching PDF snapshot while preserving legacy intents', async () => {
    row.snapshot = { ...snapshot, pdfTextSnapshot: true };
    row.snapshotHash = sha256(canonicalJson(row.snapshot));
    document = {
      ...document,
      texts: {
        monthly_fee_vnd: {
          value: '4000000',
          locked: true,
          renderedValue: '4000000',
        },
      },
    };
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'WAITING',
    );
    expect(provider.createInvite).toHaveBeenCalledTimes(1);
  });
  it('persists document and invite mappings before polling; never accepts a pending invite', async () => {
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'WAITING',
    );
    expect(row).toMatchObject({
      documentId,
      inviteId,
      stage: 'VERIFY',
      status: 'IN_PROGRESS',
      leaseUntil: null,
    });
    expect(accepted).not.toHaveBeenCalled();
    await service.process(tenantId, contractId);
    expect(provider.copyTemplate).toHaveBeenCalledTimes(1);
    expect(provider.createInvite).toHaveBeenCalledTimes(1);
  });
  it('does not mistake a signature deletion event for proof of signing', async () => {
    ready();
    provider.history.mockResolvedValue([
      {
        id: 'e'.repeat(40),
        documentId,
        event: 'deleted_signature',
        created: 1791800000,
        email: signerEmail,
        fieldId: 'd'.repeat(40),
        ip: '192.0.2.1',
      },
    ]);
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'WAITING',
    );
    expect(row.errorCode).toBe('COMMERCIAL.SIGNNOW_HISTORY_INCOMPLETE');
    expect(accepted).not.toHaveBeenCalled();
    expect(updateContract).not.toHaveBeenCalled();
  });
  it('backs off a pending signer and clears a recovered provider error', async () => {
    ready();
    row.errorCode = 'COMMERCIAL.SIGNNOW_UNAVAILABLE';
    document = {
      ...document,
      invites: [
        { id: inviteId, email: signerEmail, roleId, status: 'pending' },
      ],
    };
    const started = Date.now();
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'WAITING',
    );
    expect(row.status).toBe('IN_PROGRESS');
    expect(row.errorCode).toBeNull();
    expect(row.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(
      started + 120000,
    );
    expect(provider.history).not.toHaveBeenCalled();
    expect(accepted).not.toHaveBeenCalled();
  });
  it('accepts only after authoritative completion and immutable PDF/history persistence', async () => {
    ready();
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'COMPLETED',
    );
    expect(storage.putImmutable).toHaveBeenCalledTimes(2);
    expect(accepted).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId,
        contractId,
        userId,
        snapshotHash: row.snapshotHash,
        signedPdfHash: row.signedPdfHash,
        historyHash: row.historyHash,
      }),
    });
    expect(updateContract).toHaveBeenCalledWith({
      where: { id: contractId },
      data: expect.objectContaining({
        status: 'ACCEPTED',
        acceptedByUserId: userId,
      }),
    });
    const providerCalls = provider.getDocument.mock.calls.length;
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'COMPLETED',
    );
    expect(provider.getDocument.mock.calls).toHaveLength(providerCalls);
    expect(accepted).toHaveBeenCalledTimes(1);
  });
  it('marks a copy timeout UNKNOWN and never retries creation blindly', async () => {
    provider.copyTemplate.mockRejectedValue(
      commercialError(
        'SIGNNOW_OUTCOME_UNKNOWN',
        'Unknown',
        'DEPENDENCY_TIMEOUT',
      ),
    );
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'STOPPED',
    );
    expect(row.status).toBe('UNKNOWN');
    await service.process(tenantId, contractId);
    expect(provider.copyTemplate).toHaveBeenCalledTimes(1);
    expect(provider.createInvite).not.toHaveBeenCalled();
  });
  it('marks a stale invite attempt UNKNOWN without issuing a second invite', async () => {
    row = {
      ...row,
      documentId,
      stage: 'INVITE',
      attemptStartedAt: new Date(Date.now() - 300000),
    };
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'STOPPED',
    );
    expect(row.status).toBe('UNKNOWN');
    expect(provider.createInvite).not.toHaveBeenCalled();
  });
  it('rejects a different signer even when the provider says fulfilled', async () => {
    ready();
    document = {
      ...document,
      invites: [
        {
          id: inviteId,
          email: 'other@example.test',
          roleId,
          status: 'fulfilled',
        },
      ],
    };
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'STOPPED',
    );
    expect(row.errorCode).toBe('COMMERCIAL.SIGNNOW_SIGNER_MISMATCH');
    expect(accepted).not.toHaveBeenCalled();
  });
  it('rejects changed or unlocked commercial terms', async () => {
    ready();
    document = {
      ...document,
      texts: { monthly_fee_vnd: { value: '1', locked: false } },
    };
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'STOPPED',
    );
    expect(row.errorCode).toBe('COMMERCIAL.SIGNNOW_SNAPSHOT_MISMATCH');
    expect(accepted).not.toHaveBeenCalled();
  });
  it('rejects an injected extra text field after commercial prefilling', async () => {
    ready();
    document = {
      ...document,
      texts: {
        ...document.texts,
        unauthorized_terms: {
          value: 'Change the payable amount',
          locked: false,
        },
      },
    };
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'STOPPED',
    );
    expect(row.errorCode).toBe('COMMERCIAL.SIGNNOW_SNAPSHOT_MISMATCH');
    expect(accepted).not.toHaveBeenCalled();
    expect(storage.putImmutable).not.toHaveBeenCalled();
  });
  it('rejects a fulfilled invite whose required signature field was removed', async () => {
    ready();
    document = { ...document, requiredSignatureFieldIds: [] };
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'STOPPED',
    );
    expect(accepted).not.toHaveBeenCalled();
    expect(updateContract).not.toHaveBeenCalled();
  });
  it('rejects signer history tied explicitly to a different signature field', async () => {
    ready();
    provider.history.mockResolvedValue([
      {
        id: 'e'.repeat(40),
        documentId,
        event: 'added_signature',
        created: 1791800000,
        email: signerEmail,
        fieldId: 'f'.repeat(40),
        ip: '192.0.2.1',
      },
    ]);
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'WAITING',
    );
    expect(row.errorCode).toBe('COMMERCIAL.SIGNNOW_HISTORY_INCOMPLETE');
    expect(accepted).not.toHaveBeenCalled();
    expect(storage.putImmutable).not.toHaveBeenCalled();
  });
  it('revocation or mixed roles prevent any provider operation', async () => {
    roles = ['SELLER_OWNER', 'ORCA_ADMIN'];
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'STOPPED',
    );
    expect(row.errorCode).toBe('COMMERCIAL.SIGNER_SCOPE_REVOKED');
    expect(provider.download).not.toHaveBeenCalled();
  });
  it('storage failure leaves signing unaccepted and retries evidence, without recreating the invitation', async () => {
    ready();
    storage.putImmutable.mockRejectedValueOnce(
      commercialError(
        'STORAGE_UNAVAILABLE',
        'Storage unavailable',
        'DEPENDENCY_UNAVAILABLE',
      ),
    );
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'WAITING',
    );
    expect(accepted).not.toHaveBeenCalled();
    expect(row.status).toBe('IN_PROGRESS');
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'COMPLETED',
    );
    expect(provider.createInvite).not.toHaveBeenCalled();
    expect(accepted).toHaveBeenCalledTimes(1);
  });

  it('retries a template read timeout without creating an UNKNOWN operation', async () => {
    provider.download.mockRejectedValueOnce(
      commercialError('SIGNNOW_TIMEOUT', 'Unavailable', 'DEPENDENCY_TIMEOUT'),
    );
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'WAITING',
    );
    expect(row.status).toBe('PREPARING');
    expect(row.attemptStartedAt).toBeNull();
    expect(provider.copyTemplate).not.toHaveBeenCalled();
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'WAITING',
    );
    expect(provider.copyTemplate).toHaveBeenCalledTimes(1);
  });
  it('does not accept an agreement retired before completion', async () => {
    ready();
    agreementActive = false;
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'STOPPED',
    );
    expect(row.errorCode).toBe('COMMERCIAL.AGREEMENT_STALE');
    expect(accepted).not.toHaveBeenCalled();
  });
  it('leaves a new lease owner untouched when a slow provider response arrives', async () => {
    provider.copyTemplate.mockImplementationOnce(async () => {
      row = { ...row, leaseUntil: new Date(Date.now() + 600000) };
      return documentId;
    });
    await expect(service.process(tenantId, contractId)).resolves.toBe(
      'WAITING',
    );
    expect(row.documentId).toBeNull();
    expect(row.leaseUntil).not.toBeNull();
    expect(provider.createInvite).not.toHaveBeenCalled();
    expect(accepted).not.toHaveBeenCalled();
  });
  it('links a proven uncertain copy without copying again', async () => {
    row = {
      ...row,
      status: 'UNKNOWN',
      stage: 'COPY',
      attemptStartedAt: new Date(),
    };
    await expect(
      service.reconcile(tenantId, contractId, documentId),
    ).resolves.toBe('WAITING');
    expect(row).toMatchObject({ documentId, inviteId, status: 'IN_PROGRESS' });
    expect(provider.copyTemplate).not.toHaveBeenCalled();
    expect(provider.createInvite).toHaveBeenCalledTimes(1);
  });
  it('rejects reconciliation of a document from another template', async () => {
    row = { ...row, status: 'UNKNOWN' };
    document = { ...document, originDocumentId: '0'.repeat(40) };
    await expect(
      service.reconcile(tenantId, contractId, documentId),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.SIGNNOW_DOCUMENT_MISMATCH' });
    expect(row.status).toBe('UNKNOWN');
    expect(row.documentId).toBeNull();
    expect(row.leaseUntil).toBeNull();
    expect(provider.createInvite).not.toHaveBeenCalled();
  });
  it('never recreates an uncertain invite when no authoritative invite is found', async () => {
    row = { ...row, status: 'UNKNOWN', stage: 'INVITE', documentId };
    await expect(
      service.reconcile(tenantId, contractId, documentId),
    ).resolves.toBe('STOPPED');
    expect(row.status).toBe('UNKNOWN');
    expect(provider.createInvite).not.toHaveBeenCalled();
  });
});
