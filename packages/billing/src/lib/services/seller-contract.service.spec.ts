import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';
import { PrivateArtifactStorage } from '@orca/uploads';

import { canonicalJson, sha256 } from '../domain/commercial.rules';
import { SignNowPort } from '../ports/signnow.port';
import { SellerContractService } from './seller-contract.service';

const id = '00000001-0000-4000-8000-000000000001';
const owner: AuthPrincipal = {
  userId: id,
  sessionId: id,
  tenantId: id,
  actorScope: 'TENANT',
  roles: ['SELLER_OWNER'],
  permissions: [],
  email: 'owner@example.test',
  fullName: 'Demo Owner',
  phone: null,
  avatarUrl: null,
};
const businessProfile = {
  legalName: 'Demo Seller',
  address: 'Demo address',
  representativeName: 'Demo Owner',
  representativeTitle: 'Owner',
  authorityBasis: 'Self represented',
  phone: '0900000000',
};
const command = {
  agreementId: id,
  agreementVersionRef: 'DEMO-V3',
  operationKey: id,
};

function fixture() {
  const now = new Date('2026-01-01');
  const agreement = {
    id,
    versionRef: command.agreementVersionRef,
    planVersionId: id,
    serviceTariffVersionId: id,
    freightTariffVersionId: id,
    templateId: 'a'.repeat(40),
    templateHash: 'hash',
    providerOwnerEmail: 'sender@example.test',
    requiresAdminSignature: true,
    adminSignerEmail: 'admin@example.test',
    signerRole: 'Role 1',
    compositionMode: 'BUSINESS_PROFILE_V1',
    depositRequiredVnd: new Prisma.Decimal('3000000'),
    creditLimitVnd: new Prisma.Decimal('5000000'),
    claimCapVnd: new Prisma.Decimal('1000000'),
    plan: {
      planId: id,
      orcaPlan: { name: 'Basic', code: 'BASIC' },
      monthlyFeeVnd: new Prisma.Decimal('7000000'),
      warehouseAllowance: 1,
      salesOrderAllowance: 500,
      storageAllowanceM3: new Prisma.Decimal('1'),
      effectiveFrom: now,
      effectiveTo: null,
    },
    serviceTariff: {
      code: 'DEMO-SERVICE',
      versionNo: 1,
      status: 'PUBLISHED',
      effectiveFrom: now,
      effectiveTo: null,
    },
    freightTariff: {
      code: 'DEMO-FREIGHT',
      versionNo: 1,
      status: 'PUBLISHED',
      effectiveFrom: now,
      effectiveTo: null,
    },
  };
  let currentContractId: string | null = null;
  const createContract = jest.fn(async () => ({}));
  const createRequest = jest.fn(
    async ({ data }: { data: { contractId: string } }) => ({
      ...data,
      id,
      status: 'PREPARING',
      errorCode: null,
      completedAt: null,
      signedPdfKey: null,
      historyKey: null,
    }),
  );
  const replay = jest.fn(async (): Promise<unknown> => null);
  const tx = {
    $queryRaw: jest.fn(async () => []),
    tenant: {
      findUnique: jest.fn(async () => ({
        name: businessProfile.legalName,
        status: 'ACTIVE',
        serviceStatus: 'PENDING_ACTIVATION',
        currentContractId,
        deletedAt: null,
      })),
      update: jest.fn(async () => ({})),
    },
    tenantSetting: {
      findMany: jest.fn(async () => [
        { key: 'COMPANY_PHONE', value: businessProfile.phone },
      ]),
    },
    user: {
      findFirst: jest.fn(async () => ({
        email: owner.email,
        emailVerifiedAt: now,
      })),
    },
    commercialAgreement: { findFirst: jest.fn(async () => agreement) },
    servicePlanVersion: {
      findFirst: jest.fn(async () => ({ agreements: [{ id }] })),
    },
    sellerContract: { create: createContract },
    contractSigningRequest: {
      findUnique: replay,
      findFirst: jest.fn(),
      create: createRequest,
    },
    outboxEvent: { createMany: jest.fn(async () => ({ count: 1 })) },
  };
  const service = new SellerContractService(
    {
      withOrcaActor: async (
        _context: OrcaDatabaseContext,
        work: (transaction: typeof tx) => Promise<unknown>,
      ) => work(tx),
    } as unknown as PrismaService,
    {
      isConfigured: () => true,
      adminSignerEmail: () => 'admin@example.test',
      environment: () => 'https://api-eval.signnow.com',
    } as unknown as SignNowPort,
    {} as PrivateArtifactStorage,
  );
  return {
    service,
    agreement,
    createContract,
    createRequest,
    replay,
    tx,
    setCurrent: (value: string) => {
      currentContractId = value;
    },
  };
}

describe('SellerContractService.startSigning', () => {
  it('rejects an older agreement when the effective plan has published a replacement', async () => {
    const test = fixture();
    test.tx.servicePlanVersion.findFirst.mockResolvedValue({
      agreements: [{ id: '00000001-0000-4000-8000-000000000099' }],
    });
    await expect(
      test.service.startSigning(owner, command, undefined),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.AGREEMENT_STALE',
    });
    expect(test.createContract).not.toHaveBeenCalled();
  });
  it.each([
    [{ legalName: 'Another business' }, 'BUSINESS_NAME_MISMATCH'],
    [{ phone: '0911111111' }, 'BUSINESS_PHONE_MISMATCH'],
  ])(
    'rejects signing details that differ from registration (%s)',
    async (changes, code) => {
      const f = fixture();
      await expect(
        f.service.startSigning(
          owner,
          { ...command, businessProfile: { ...businessProfile, ...changes } },
          undefined,
        ),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.' + code });
      expect(f.createRequest).not.toHaveBeenCalled();
    },
  );

  it('requires the registered tax ID when present', async () => {
    const f = fixture();
    f.tx.tenantSetting.findMany.mockResolvedValue([
      { key: 'COMPANY_TAX_ID', value: '1234567890' },
    ]);
    await expect(
      f.service.startSigning(owner, { ...command, businessProfile }, undefined),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.BUSINESS_TAX_ID_MISMATCH' });
    expect(f.createRequest).not.toHaveBeenCalled();
  });
  it('freezes seller declarations, authenticated email and the published 7M fee only after choosing', async () => {
    const f = fixture();
    await f.service.startSigning(
      owner,
      { ...command, businessProfile },
      undefined,
    );
    expect(f.createRequest).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: owner.tenantId,
        signerEmail: owner.email,
        snapshot: expect.objectContaining({
          adminSignerEmail: 'admin@example.test',
          businessProfile,
          values: expect.objectContaining({
            seller_name: businessProfile.legalName,
            seller_address: businessProfile.address,
            seller_email: owner.email,
            monthly_fee_vnd: '7000000',
            seller_representative_name: businessProfile.representativeName,
          }),
        }),
      }),
    });
    const snapshot = f.createRequest.mock.calls[0]?.[0].data;
    expect(snapshot).toBeDefined();
    expect(f.createContract).toHaveBeenCalledTimes(1);
  });
  it('rejects a new signing request against the previous single-signer agreement', async () => {
    const f = fixture();
    f.agreement.requiresAdminSignature = false;

    await expect(
      f.service.startSigning(owner, { ...command, businessProfile }, undefined),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_ADMIN_SIGNER_UNAVAILABLE',
    });
    expect(f.createContract).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
  it('rejects a configured representative different from the published signer', async () => {
    const f = fixture();
    f.agreement.adminSignerEmail = 'other-admin@example.test';
    await expect(
      f.service.startSigning(owner, { ...command, businessProfile }, undefined),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_ADMIN_SIGNER_UNAVAILABLE',
    });
    expect(f.createContract).not.toHaveBeenCalled();
  });

  it.each([
    {
      status: 'FAILED',
      documentId: null,
      attemptStartedAt: null,
      errorCode: null,
      canRestart: true,
    },
    {
      status: 'FAILED',
      documentId: null,
      attemptStartedAt: new Date(),
      errorCode: null,
      canRestart: false,
    },
    {
      status: 'FAILED',
      documentId: 'a'.repeat(40),
      attemptStartedAt: null,
      errorCode: null,
      canRestart: false,
    },
    {
      status: 'UNKNOWN',
      documentId: null,
      attemptStartedAt: null,
      errorCode: null,
      canRestart: false,
    },
    {
      status: 'CANCELLED',
      documentId: 'a'.repeat(40),
      attemptStartedAt: null,
      errorCode: 'COMMERCIAL.SIGNNOW_INVITES_CLOSED',
      canRestart: true,
    },
  ])(
    'validates replacement of the current signing request ($status, $canRestart)',
    async ({ canRestart, ...previous }) => {
      const f = fixture();
      f.setCurrent(id);
      f.tx.contractSigningRequest.findFirst.mockResolvedValue({
        ...previous,
        inviteId: null,
        leaseUntil: null,
      });
      const start = f.service.startSigning(
        owner,
        { ...command, businessProfile },
        undefined,
      );
      if (canRestart) {
        await expect(start).resolves.toMatchObject({ status: 'PREPARING' });
        expect(f.createContract).toHaveBeenCalledTimes(1);
      } else {
        await expect(start).rejects.toMatchObject({
          code: 'COMMERCIAL.CURRENT_CONTRACT_EXISTS',
        });
        expect(f.createContract).not.toHaveBeenCalled();
      }
    },
  );
  it('rejects missing required profile without creating a contract, request or outbox', async () => {
    const f = fixture();
    await expect(
      f.service.startSigning(owner, command, undefined),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.BUSINESS_PROFILE_REQUIRED' });
    expect(f.createContract).not.toHaveBeenCalled();
    expect(f.createRequest).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
  it('preserves legacy standard preparation without demanding newly added fields', async () => {
    const f = fixture();
    f.agreement.compositionMode = 'EXISTING_FIELDS';
    await f.service.startSigning(owner, command, undefined);
    expect(f.createRequest).toHaveBeenCalledWith({
      data: expect.objectContaining({
        snapshot: expect.objectContaining({
          values: expect.objectContaining({
            seller_name: businessProfile.legalName,
          }),
        }),
      }),
    });
  });
  it('does not reinterpret a legacy template when new profile data is supplied', async () => {
    const f = fixture();
    f.agreement.compositionMode = 'EXISTING_FIELDS';
    await expect(
      f.service.startSigning(owner, { ...command, businessProfile }, undefined),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.BUSINESS_PROFILE_UNSUPPORTED',
    });
    expect(f.createContract).not.toHaveBeenCalled();
  });
  it('rejects a changed contracting party on the same durable operation', async () => {
    const f = fixture();
    const snapshot = {
      businessProfile,
      values: { monthly_fee_vnd: '7000000' },
    };
    f.replay.mockResolvedValue({
      id,
      contractId: id,
      contract: {
        agreementId: id,
        agreementVersionRef: command.agreementVersionRef,
      },
      createdByUserId: id,
      snapshot,
      snapshotHash: sha256(canonicalJson(snapshot)),
    });
    await expect(
      f.service.startSigning(
        owner,
        {
          ...command,
          businessProfile: { ...businessProfile, address: 'Changed address' },
        },
        undefined,
      ),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.IDEMPOTENCY_CONFLICT' });
    expect(f.createContract).not.toHaveBeenCalled();
  });
  it('returns an identical profile retry without duplicating a contract or outbox', async () => {
    const f = fixture();
    f.replay.mockResolvedValue({
      id,
      contractId: id,
      status: 'PREPARING',
      errorCode: null,
      completedAt: null,
      signedPdfKey: null,
      historyKey: null,
      contract: {
        agreementId: id,
        agreementVersionRef: command.agreementVersionRef,
      },
      createdByUserId: id,
      snapshot: { businessProfile },
    });
    await expect(
      f.service.startSigning(owner, { ...command, businessProfile }, undefined),
    ).resolves.toMatchObject({ id, contractId: id });
    expect(f.createContract).not.toHaveBeenCalled();
    expect(f.tx.outboxEvent.createMany).not.toHaveBeenCalled();
  });
  it('does not let another choice replace an existing personal contract', async () => {
    const f = fixture();
    f.setCurrent(id);
    await expect(
      f.service.startSigning(owner, { ...command, businessProfile }, undefined),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.CURRENT_CONTRACT_EXISTS' });
    expect(f.createContract).not.toHaveBeenCalled();
  });
  it('denies Staff before any transaction or provider request', async () => {
    const f = fixture();
    await expect(
      f.service.startSigning(
        { ...owner, roles: ['SELLER_STAFF'] },
        { ...command, businessProfile },
        undefined,
      ),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.SELLER_OWNER_REQUIRED' });
    expect(f.tx.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('SellerContractService.signingSession for ORCA', () => {
  const admin: AuthPrincipal = {
    ...owner,
    actorScope: 'PLATFORM',
    tenantId: null,
    roles: ['ORCA_ADMIN'],
    email: 'admin@example.test',
  };
  const documentId = 'a'.repeat(40);
  const ownerInvite = 'b'.repeat(40);
  const adminInvite = 'c'.repeat(40);

  it.each([
    {
      actor: admin,
      ownerStatus: 'pending',
      adminStatus: 'pending',
      expectedCode: null,
    },
    {
      actor: { ...admin, email: 'another-admin@example.test' },
      ownerStatus: 'pending',
      adminStatus: 'pending',
      expectedCode: 'COMMERCIAL.SIGNING_SESSION_UNAVAILABLE',
    },
    {
      actor: owner,
      ownerStatus: 'fulfilled',
      adminStatus: 'pending',
      expectedCode: 'COMMERCIAL.SIGNING_WAITING_FOR_ADMIN',
    },
    {
      actor: owner,
      ownerStatus: 'fulfilled',
      adminStatus: 'fulfilled',
      expectedCode: 'COMMERCIAL.SIGNING_WAITING_FOR_VERIFICATION',
    },
    {
      actor: admin,
      ownerStatus: 'pending',
      adminStatus: 'fulfilled',
      expectedCode: 'COMMERCIAL.SIGNING_WAITING_FOR_OWNER',
    },
    {
      actor: admin,
      ownerStatus: 'fulfilled',
      adminStatus: 'fulfilled',
      expectedCode: 'COMMERCIAL.SIGNING_WAITING_FOR_VERIFICATION',
    },
  ])(
    'reopens signing or reports progress for $actor.actorScope ($expectedCode)',
    async ({ actor, ownerStatus, adminStatus, expectedCode }) => {
      const snapshot = { adminSignerEmail: admin.email };
      const row = {
        id,
        documentId,
        inviteId: ownerInvite,
        signerRole: 'Seller Owner',
        signerEmail: owner.email,
        snapshot,
        snapshotHash: sha256(canonicalJson(snapshot)),
        providerEnvironment: 'eval',
      };
      const tx = {
        contractSigningRequest: { findFirst: jest.fn().mockResolvedValue(row) },
      };
      const getDocument = jest.fn().mockResolvedValue({
        name: `ORCA-${id}`,
        roleId: 'owner-role',
        adminRole: { id: 'admin-role' },
        invites: [
          {
            id: ownerInvite,
            email: owner.email,
            roleId: 'owner-role',
            status: ownerStatus,
          },
          {
            id: adminInvite,
            email: admin.email,
            roleId: 'admin-role',
            status: adminStatus,
          },
        ],
      });
      const signingUrl = 'https://app-eval.signnow.com/sign/example';
      const signingLink = jest.fn().mockResolvedValue(signingUrl);
      const service = new SellerContractService(
        {
          withOrcaActor: async (
            _context: OrcaDatabaseContext,
            work: (transaction: typeof tx) => Promise<unknown>,
          ) => work(tx),
        } as unknown as PrismaService,
        {
          environment: () => 'eval',
          getDocument,
          signingLink,
        } as unknown as SignNowPort,
        {} as PrivateArtifactStorage,
      );

      const session = service.signingSession(actor, id);

      if (expectedCode === null) {
        await expect(session).resolves.toEqual({
          signingUrl,
          expiresInSeconds: 900,
        });
        expect(signingLink).toHaveBeenCalledWith(documentId, adminInvite);
      } else {
        await expect(session).rejects.toMatchObject({
          code: expectedCode,
        });
        if (actor.actorScope === 'PLATFORM' && actor.email !== admin.email)
          expect(getDocument).not.toHaveBeenCalled();
        expect(signingLink).not.toHaveBeenCalled();
      }
    },
  );
});
