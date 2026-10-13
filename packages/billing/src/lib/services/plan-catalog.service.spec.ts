import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@smartchain/db';
import type { AuthPrincipal } from '@smartchain/iam';
import { PrivateArtifactStorage } from '@smartchain/uploads';

import { sha256 } from '../domain/commercial.rules';
import { SignNowPort } from '../ports/signnow.port';
import {
  PlanCatalogService,
  COMMERCIAL_TEMPLATE_FIELDS,
  BUSINESS_PROFILE_TEMPLATE_FIELDS,
} from './plan-catalog.service';

const id = '00000001-0000-4000-8000-000000000001';
const admin: AuthPrincipal = {
  userId: id,
  sessionId: id,
  tenantId: null,
  actorScope: 'PLATFORM',
  roles: ['ORCA_ADMIN'],
  permissions: [],
  email: 'admin@example.test',
  fullName: 'Synthetic Admin',
  phone: null,
  avatarUrl: null,
};
const input = {
  planVersionId: id,
  serviceTariffVersionId: id,
  freightTariffVersionId: id,
  templateId: 'a'.repeat(40),
  signerRole: 'Role 1',
  versionRef: 'ORCA-REV2-TEST',
  claimCapVnd: '1000000',
  compositionMode: 'EXISTING_FIELDS' as const,
};

describe('PlanCatalogService.publishAgreement', () => {
  let code: string;
  let planAvailable: boolean;
  let fields: string[];
  let pages: number;
  let create: jest.Mock;
  let provider: { getDocument: jest.Mock; download: jest.Mock };
  let storage: { putImmutable: jest.Mock };
  let service: PlanCatalogService;
  beforeEach(() => {
    code = 'BASIC';
    planAvailable = true;
    fields = [...COMMERCIAL_TEMPLATE_FIELDS];
    pages = 30;
    create = jest.fn(
      async ({ data }: { data: { id: string; versionRef: string } }) => data,
    );
    const tx = {
      servicePlanVersion: {
        findUnique: jest.fn(async () =>
          planAvailable
            ? {
                id,
                orcaPlan: { code },
                monthlyFeeVnd: new Prisma.Decimal('4000000'),
              }
            : null,
        ),
      },
      serviceTariffVersion: { findFirst: jest.fn(async () => ({ id })) },
      sellerFreightTariffVersion: { findFirst: jest.fn(async () => ({ id })) },
      commercialAgreement: { create },
    };
    const prisma = {
      withOrcaActor: jest.fn(
        async (
          _context: OrcaDatabaseContext,
          work: (transaction: typeof tx) => Promise<unknown>,
        ) => work(tx),
      ),
    };
    provider = {
      getDocument: jest.fn(async () => ({
        id: input.templateId,
        pageCount: pages,
        fieldNames: fields,
        requiredSignatureFieldIds: ['b'.repeat(40)],
        ownerEmail: 'sender@example.test',
      })),
      download: jest.fn(async () => Buffer.from('%PDF-synthetic')),
    };
    storage = { putImmutable: jest.fn(async () => 'synthetic-hash') };
    service = new PlanCatalogService(
      prisma as unknown as PrismaService,
      provider as unknown as SignNowPort,
      storage as unknown as PrivateArtifactStorage,
      new ConfigService(),
    );
  });
  it.each(['BASIC', 'STANDARD'])(
    'publishes the complete new template and freezes its original PDF for %s',
    async (planCode) => {
      code = planCode;
      await expect(
        service.publishAgreement(admin, input),
      ).resolves.toMatchObject({ versionRef: input.versionRef });
      expect(provider.download).toHaveBeenCalledWith(
        input.templateId,
        false,
        true,
      );
      expect(storage.putImmutable).toHaveBeenCalledWith(
        expect.stringContaining('commercial/agreements/'),
        Buffer.from('%PDF-synthetic'),
        'application/pdf',
      );
      expect(create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          compositionMode: 'EXISTING_FIELDS',
          templateHash: sha256(Buffer.from('%PDF-synthetic')),
          depositRequiredVnd: new Prisma.Decimal('3000000'),
          creditLimitVnd: new Prisma.Decimal('5000000'),
          claimCapVnd: new Prisma.Decimal('1000000'),
        }),
      });
    },
  );
  it('rejects Enterprise standard publication before any provider or artifact operation', async () => {
    code = 'ENTERPRISE';
    await expect(service.publishAgreement(admin, input)).rejects.toMatchObject({
      code: 'COMMERCIAL.STANDARD_PLAN_REQUIRED',
    });
    expect(provider.getDocument).not.toHaveBeenCalled();
    expect(provider.download).not.toHaveBeenCalled();
    expect(storage.putImmutable).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
  it('rejects missing published terms before reading the provider document', async () => {
    planAvailable = false;
    await expect(service.publishAgreement(admin, input)).rejects.toMatchObject({
      code: 'COMMERCIAL.PUBLISHED_TERMS_REQUIRED',
    });
    expect(provider.getDocument).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
  it.each(COMMERCIAL_TEMPLATE_FIELDS)(
    'rejects a template missing frozen field %s',
    async (missing) => {
      fields = fields.filter((name) => name !== missing);
      await expect(
        service.publishAgreement(admin, input),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.SIGNNOW_TEMPLATE_FIELDS_MISSING',
      });
      expect(storage.putImmutable).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    },
  );
  it('keeps the old 16-page reference hash guard rather than applying it to the new PDF', async () => {
    pages = 16;
    await expect(
      service.publishAgreement(admin, {
        ...input,
        compositionMode: 'ORCA_REFERENCE_16_V1',
      }),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_TEMPLATE_LAYOUT_MISMATCH',
    });
    expect(storage.putImmutable).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
  it('does not publish an agreement when private PDF persistence fails', async () => {
    storage.putImmutable.mockRejectedValue(
      new Error('Synthetic storage outage'),
    );
    await expect(service.publishAgreement(admin, input)).rejects.toThrow(
      'Synthetic storage outage',
    );
    expect(create).not.toHaveBeenCalled();
  });
  it('publishes the explicitly versioned contracting party template', async () => {
    fields = [
      ...COMMERCIAL_TEMPLATE_FIELDS,
      ...BUSINESS_PROFILE_TEMPLATE_FIELDS,
    ];
    await expect(
      service.publishAgreement(admin, {
        ...input,
        compositionMode: 'BUSINESS_PROFILE_V1',
      }),
    ).resolves.toMatchObject({ versionRef: input.versionRef });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ compositionMode: 'BUSINESS_PROFILE_V1' }),
    });
  });
  it.each(BUSINESS_PROFILE_TEMPLATE_FIELDS)(
    'rejects a profile template missing frozen field %s',
    async (missing) => {
      fields = [
        ...COMMERCIAL_TEMPLATE_FIELDS,
        ...BUSINESS_PROFILE_TEMPLATE_FIELDS,
      ].filter((name) => name !== missing);
      await expect(
        service.publishAgreement(admin, {
          ...input,
          compositionMode: 'BUSINESS_PROFILE_V1',
        }),
      ).rejects.toMatchObject({
        code: 'COMMERCIAL.SIGNNOW_TEMPLATE_FIELDS_MISSING',
      });
      expect(create).not.toHaveBeenCalled();
    },
  );
});

describe('PlanCatalogService.createVersion', () => {
  function fixture() {
    const create = jest.fn(async () => ({ id }));
    const tx = {
      subscriptionPlan: { findUnique: jest.fn(async () => ({ id })) },
      $queryRaw: jest.fn(async () => []),
      servicePlanVersion: { findFirst: jest.fn(async () => null), create },
    };
    const service = new PlanCatalogService(
      {
        withOrcaActor: async (
          _context: OrcaDatabaseContext,
          work: (transaction: typeof tx) => Promise<unknown>,
        ) => work(tx),
      } as unknown as PrismaService,
      {} as SignNowPort,
      {} as PrivateArtifactStorage,
      new ConfigService(),
    );
    return { service, create };
  }
  const command = {
    expectedVersionNo: 0,
    code: 'BASIC' as const,
    name: 'Basic',
    monthlyFeeVnd: '7000000',
    salesOrderAllowance: 500,
    warehouseAllowance: 1,
    storageAllowanceM3: '1',
    includedServices: [],
    effectiveFrom: '2026-10-13',
  };
  it('publishes Basic at the explicitly confirmed 7M fee', async () => {
    const f = fixture();
    await expect(f.service.createVersion(admin, command)).resolves.toEqual({
      id,
    });
    expect(f.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        monthlyFeeVnd: new Prisma.Decimal('7000000'),
        versionNo: 1,
      }),
    });
  });
  it.each(['4000000', '8000000'])(
    'rejects unapproved Basic price %s without publishing',
    async (fee) => {
      const f = fixture();
      await expect(
        f.service.createVersion(admin, { ...command, monthlyFeeVnd: fee }),
      ).rejects.toMatchObject({ code: 'COMMERCIAL.PLAN_DEFAULTS_MISMATCH' });
      expect(f.create).not.toHaveBeenCalled();
    },
  );
});
