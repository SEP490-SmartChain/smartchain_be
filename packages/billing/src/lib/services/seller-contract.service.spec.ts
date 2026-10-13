import { Prisma } from '@prisma/client';
import { PrismaService, type OrcaDatabaseContext } from '@smartchain/db';
import type { AuthPrincipal } from '@smartchain/iam';
import { PrivateArtifactStorage } from '@smartchain/uploads';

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
        name: 'Account label',
        status: 'ACTIVE',
        serviceStatus: 'PENDING_ACTIVATION',
        currentContractId,
        deletedAt: null,
      })),
      update: jest.fn(async () => ({})),
    },
    user: {
      findFirst: jest.fn(async () => ({
        email: owner.email,
        emailVerifiedAt: now,
      })),
    },
    commercialAgreement: { findFirst: jest.fn(async () => agreement) },
    servicePlanVersion: { findFirst: jest.fn(async () => ({ id })) },
    sellerContract: { create: createContract },
    contractSigningRequest: { findUnique: replay, create: createRequest },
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
          values: expect.objectContaining({ seller_name: 'Account label' }),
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
