import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';
import { PrivateArtifactStorage } from '@orca/uploads';

import { sha256 } from '../domain/commercial.rules';
import {
  selectPlanServices,
  storePlanServices,
} from '../domain/plan-included-services';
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
const tariff = {
  id,
  status: 'PUBLISHED',
  effectiveFrom: new Date(0),
  effectiveTo: null,
};
const savedAgreement = {
  ...input,
  id,
  adminSignerEmail: 'admin@example.test',
  serviceTariff: tariff,
  freightTariff: tariff,
  depositRequiredVnd: new Prisma.Decimal('1230000'),
  creditLimitVnd: new Prisma.Decimal('4560000'),
  claimCapVnd: new Prisma.Decimal('7890000'),
};

describe('PlanCatalogService', () => {
  let code: string;
  let planAvailable: boolean;
  let findPlanVersions: jest.Mock;
  let findFreightTariff: jest.Mock;
  let findNewerVersion: jest.Mock;
  let findServiceTariff: jest.Mock;
  let hasActiveAdminEmail: jest.Mock;
  let fields: string[];
  let pages: number;
  let create: jest.Mock;
  let provider: { getDocument: jest.Mock; download: jest.Mock };
  let storage: { putImmutable: jest.Mock };
  let service: PlanCatalogService;
  it('reports the published agreement reference per plan version', async () => {
    const plan = {
      id,
      planId: id,
      orcaPlan: { code: 'BASIC', name: 'Basic' },
      monthlyFeeVnd: new Prisma.Decimal('4000000'),
      storageAllowanceM3: new Prisma.Decimal('10'),
      effectiveFrom: new Date('2026-11-01T00:00:00.000Z'),
      effectiveTo: null,
      includedServices: ['Miễn phí đóng gói', 'PICK_PACK_ORDER'],
    };
    findPlanVersions.mockResolvedValue([
      {
        ...plan,
        versionNo: 2,
        includedServices: storePlanServices(
          { inboundCartonAllowance: '5' },
          selectPlanServices(['RETURN_HANDLING']),
        ),
        agreements: [{ ...savedAgreement, versionRef: 'BASIC-V2' }],
      },
      { ...plan, versionNo: 1, agreements: [] },
    ]);

    jest.spyOn(service, 'list').mockResolvedValue({
      plans: [],
      signingConfigured: true,
      mockPaymentsEnabled: false,
      warehouseSelectionEnabled: false,
    });

    const result = await service.publishedTerms(admin);

    expect(result.includedServiceOptions.map(({ code }) => code)).toEqual([
      'PICK_PACK_ORDER',
      'INBOUND_CARTON',
      'STORAGE_M3_DAY',
      'RETURN_HANDLING',
    ]);
    expect(result.plans).toMatchObject([
      {
        versionNo: 2,
        includedServices: ['Xử lý hàng hoàn'],
        includedServiceSelections: [
          {
            code: 'RETURN_HANDLING',
            labelVi: 'Xử lý hàng hoàn',
            labelEn: 'Return handling',
          },
        ],
        publishedAgreementVersionRef: 'BASIC-V2',
        availableAgreementVersionRef: null,
        publishedAgreement: {
          templateId: input.templateId,
          signerRole: input.signerRole,
          serviceTariffVersionId: id,
          depositRequiredVnd: '1230000',
          creditLimitVnd: '4560000',
          claimCapVnd: '7890000',
        },
      },
      {
        versionNo: 1,
        publishedAgreementVersionRef: null,
        includedServices: ['Miễn phí đóng gói', 'PICK_PACK_ORDER'],
      },
    ]);
    expect(result.plans[1]).not.toHaveProperty('includedServiceSelections');
  });

  it('lists the last published plan until a newer published plan takes over', async () => {
    const plan = {
      id,
      planId: id,
      versionNo: 1,
      orcaPlan: { code: 'BASIC', name: 'Basic' },
      monthlyFeeVnd: new Prisma.Decimal('4000000'),
      storageAllowanceM3: new Prisma.Decimal('10'),
      effectiveFrom: new Date(0),
      effectiveTo: null,
      agreements: [savedAgreement],
      includedServices: ['Mô tả lịch sử'],
    };
    const newer = {
      ...plan,
      id: '00000001-0000-4000-8000-000000000002',
      versionNo: 2,
      includedServices: {
        inboundCartonAllowance: '2',
        planServiceDisplay: {
          version: 1,
          selections: [
            {
              code: 'RETURN_HANDLING',
              labelVi: 'Nhãn đã công bố',
              labelEn: 'Published label',
            },
          ],
        },
      },
    };
    findPlanVersions.mockResolvedValueOnce([plan]).mockResolvedValueOnce([]);
    await expect(service.list(admin)).resolves.toMatchObject({
      warehouseSelectionEnabled: false,
      plans: [
        {
          id,
          versionNo: 1,
          agreementVersionRef: input.versionRef,
          includedServiceLabels: [
            { labelVi: 'Mô tả lịch sử', labelEn: 'Mô tả lịch sử' },
          ],
        },
      ],
    });
    expect(findPlanVersions).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        distinct: ['planId'],
        where: expect.objectContaining({
          agreements: {
            some: { retiredAt: null, requiresAdminSignature: true },
          },
        }),
      }),
    );

    findPlanVersions.mockResolvedValueOnce([newer]).mockResolvedValueOnce([]);
    const catalog = await service.list(admin);
    expect(catalog.plans[0]?.includedServiceLabels).toEqual([
      { labelVi: 'Nhãn đã công bố', labelEn: 'Published label' },
    ]);
    expect(findPlanVersions).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({ planId: { notIn: [id] } }),
      }),
    );

    findPlanVersions
      .mockResolvedValueOnce([newer])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([newer, plan]);
    await expect(service.publishedTerms(admin)).resolves.toMatchObject({
      plans: [
        {
          versionNo: 2,
          availableAgreementVersionRef: input.versionRef,
          supersededByPlanVersionNo: null,
        },
        {
          versionNo: 1,
          availableAgreementVersionRef: null,
          supersededByPlanVersionNo: 2,
        },
      ],
    });
    const enabledService = new PlanCatalogService(
      {
        withOrcaActor: jest.fn(
          async (
            _context: OrcaDatabaseContext,
            work: (transaction: {
              servicePlanVersion: { findMany: jest.Mock };
            }) => Promise<unknown>,
          ) => work({ servicePlanVersion: { findMany: findPlanVersions } }),
        ),
      } as unknown as PrismaService,
      {
        ...provider,
        isConfigured: () => true,
        adminSignerEmail: () => 'admin@example.test',
      } as unknown as SignNowPort,
      storage as unknown as PrivateArtifactStorage,
      new ConfigService({ COMMERCIAL_WAREHOUSE_SELECTION_ENABLED: 'true' }),
      {
        hasActiveAdminEmail,
      } as unknown as import('@orca/iam').PlatformStaffService,
    );
    findPlanVersions.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await expect(enabledService.list(admin)).resolves.toMatchObject({
      warehouseSelectionEnabled: true,
    });
  });

  beforeEach(() => {
    code = 'BASIC';
    planAvailable = true;
    findPlanVersions = jest.fn();
    findFreightTariff = jest.fn(async () => tariff);
    findNewerVersion = jest.fn().mockResolvedValue(null);
    findServiceTariff = jest.fn().mockResolvedValue(tariff);
    hasActiveAdminEmail = jest.fn().mockResolvedValue(true);
    fields = [...COMMERCIAL_TEMPLATE_FIELDS];
    pages = 30;
    create = jest.fn(
      async ({ data }: { data: { id: string; versionRef: string } }) => data,
    );
    const tx = {
      $queryRaw: jest.fn(async () => []),
      servicePlanVersion: {
        findMany: findPlanVersions,
        findFirst: findNewerVersion,
        findUnique: jest.fn(async () =>
          planAvailable
            ? {
                id,
                planId: id,
                versionNo: 1,
                effectiveFrom: new Date(0),
                effectiveTo: null,
                orcaPlan: { code },
                monthlyFeeVnd: new Prisma.Decimal('4000000'),
              }
            : null,
        ),
      },
      serviceTariffVersion: {
        findFirst: findServiceTariff,
        findMany: jest.fn(async () => []),
      },
      sellerFreightTariffVersion: {
        findFirst: findFreightTariff,
        findMany: jest.fn(async () => []),
      },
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
        adminRole: {
          id: 'admin-role',
          requiredSignatureFieldIds: ['admin-signature'],
        },
        requiredSignatureFieldIds: ['b'.repeat(40)],
        ownerEmail: 'sender@example.test',
      })),
      download: jest.fn(async () => Buffer.from('%PDF-synthetic')),
    };
    storage = { putImmutable: jest.fn(async () => 'synthetic-hash') };
    service = new PlanCatalogService(
      prisma as unknown as PrismaService,
      {
        ...provider,
        isConfigured: () => true,
        adminSignerEmail: () => 'admin@example.test',
      } as unknown as SignNowPort,
      storage as unknown as PrivateArtifactStorage,
      new ConfigService(),
      {
        hasActiveAdminEmail,
      } as unknown as import('@orca/iam').PlatformStaffService,
    );
  });
  it('defaults a new standard agreement to the published CARRIER_API reference', async () => {
    const { freightTariffVersionId: _id, ...withoutTariff } = input;
    await service.publishAgreement(admin, withoutTariff);

    expect(findFreightTariff).toHaveBeenCalledWith({
      where: { code: 'CARRIER_API', status: 'PUBLISHED' },
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ freightTariffVersionId: id }),
      }),
    );
  });
  it('rejects an inactive or unauthorized representative before preparing a template', async () => {
    hasActiveAdminEmail.mockResolvedValue(false);
    await expect(service.publishAgreement(admin, input)).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_ADMIN_SIGNER_UNAVAILABLE',
    });
    expect(hasActiveAdminEmail).toHaveBeenCalledWith(
      admin,
      'admin@example.test',
    );
    expect(provider.getDocument).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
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
  it('rejects tariffs that expire before new terms open', async () => {
    findServiceTariff.mockResolvedValue({
      ...tariff,
      effectiveTo: new Date(1),
    });
    await expect(service.publishAgreement(admin, input)).rejects.toMatchObject({
      code: 'COMMERCIAL.PUBLISHED_TERMS_REQUIRED',
    });
    expect(provider.getDocument).not.toHaveBeenCalled();
  });
  it('rejects replacement on a plan version superseded by a newer published version', async () => {
    findNewerVersion.mockResolvedValue({ id });
    await expect(service.publishAgreement(admin, input)).rejects.toMatchObject({
      code: 'COMMERCIAL.PLAN_VERSION_STALE',
    });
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
  it('rejects new publication of the legacy single-signer layout', async () => {
    pages = 16;
    await expect(
      service.publishAgreement(admin, {
        ...input,
        compositionMode: 'ORCA_REFERENCE_16_V1',
      }),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.SIGNNOW_TEMPLATE_INVALID',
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
    const latest = jest.fn();
    latest.mockResolvedValue(null);
    const tx = {
      subscriptionPlan: { findUnique: jest.fn(async () => ({ id })) },
      $queryRaw: jest.fn(async () => []),
      servicePlanVersion: { findFirst: latest, create },
    };
    const withOrcaActor = jest.fn(
      async (
        _context: OrcaDatabaseContext,
        work: (transaction: typeof tx) => Promise<unknown>,
      ) => work(tx),
    );
    const service = new PlanCatalogService(
      { withOrcaActor } as unknown as PrismaService,
      {} as SignNowPort,
      {} as PrivateArtifactStorage,
      new ConfigService(),
      {} as import('@orca/iam').PlatformStaffService,
    );
    return { service, create, latest, withOrcaActor };
  }
  const command = {
    expectedVersionNo: 0,
    code: 'BASIC' as const,
    name: 'Basic',
    monthlyFeeVnd: '4000000',
    salesOrderAllowance: 500,
    warehouseAllowance: 1,
    storageAllowanceM3: '10',
    includedServices: [],
    effectiveFrom: '2026-10-13',
  };
  it('publishes Basic at the SRS 4M fee', async () => {
    const f = fixture();
    await expect(f.service.createVersion(admin, command)).resolves.toEqual({
      id,
    });
    expect(f.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        monthlyFeeVnd: new Prisma.Decimal('4000000'),
        versionNo: 1,
        includedServices: {
          planServiceDisplay: { version: 1, selections: [] },
        },
      }),
    });
  });
  it.each([0, 1])(
    'returns the existing Enterprise version when identical terms are sent with expected version %s',
    async (expectedVersionNo) => {
      const f = fixture();
      const terms = {
        ...command,
        code: 'ENTERPRISE' as const,
        name: 'Enterprise KiotViet',
        monthlyFeeVnd: '8000000',
      };
      f.latest.mockResolvedValue({
        ...terms,
        id,
        versionNo: 1,
        publishedByPlatformUserId: admin.userId,
        monthlyFeeVnd: new Prisma.Decimal(terms.monthlyFeeVnd),
        storageAllowanceM3: new Prisma.Decimal(terms.storageAllowanceM3),
        effectiveFrom: new Date(terms.effectiveFrom),
        includedServices: storePlanServices(undefined, []),
      });

      await expect(
        f.service.createVersion(admin, { ...terms, expectedVersionNo }),
      ).resolves.toEqual({ id });
      expect(f.create).not.toHaveBeenCalled();
    },
  );
  it('rejects unapproved codes before opening a write transaction', async () => {
    const f = fixture();
    await expect(
      f.service.createVersion(admin, {
        ...command,
        includedServices: ['COMBO'],
      }),
    ).rejects.toMatchObject({
      code: 'COMMERCIAL.INVALID_INCLUDED_SERVICE_CODE',
      details: { field: 'includedServices' },
    });
    expect(f.withOrcaActor).not.toHaveBeenCalled();
  });
  it('keeps the underlying JSON configuration and deduplicates the selected codes', async () => {
    const f = fixture();
    const configuration = {
      inboundCartonAllowance: '5',
      prioritySupport: true,
    };
    f.latest.mockResolvedValue({
      ...command,
      versionNo: 1,
      monthlyFeeVnd: new Prisma.Decimal(command.monthlyFeeVnd),
      storageAllowanceM3: new Prisma.Decimal(command.storageAllowanceM3),
      effectiveFrom: new Date(command.effectiveFrom),
      includedServices: configuration,
    });
    await expect(
      f.service.createVersion(admin, {
        ...command,
        expectedVersionNo: 1,
        includedServices: [
          'PICK_PACK_ORDER',
          'INBOUND_CARTON',
          'PICK_PACK_ORDER',
        ],
      }),
    ).resolves.toEqual({ id });
    expect(f.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        versionNo: 2,
        includedServices: {
          ...configuration,
          planServiceDisplay: {
            version: 1,
            selections: [
              {
                code: 'INBOUND_CARTON',
                labelVi: 'Tiếp nhận thùng hàng nhập kho',
                labelEn: 'Inbound carton receiving',
              },
              {
                code: 'PICK_PACK_ORDER',
                labelVi: 'Soạn và đóng gói đơn hàng',
                labelEn: 'Order picking and packing',
              },
            ],
          },
        },
      }),
    });
  });
  it('recognizes a reordered duplicate retry against the frozen selection', async () => {
    const f = fixture();
    const selections = selectPlanServices([
      'PICK_PACK_ORDER',
      'RETURN_HANDLING',
    ]);
    f.latest.mockResolvedValue({
      ...command,
      id,
      versionNo: 2,
      publishedByPlatformUserId: admin.userId,
      monthlyFeeVnd: new Prisma.Decimal(command.monthlyFeeVnd),
      storageAllowanceM3: new Prisma.Decimal(command.storageAllowanceM3),
      effectiveFrom: new Date(command.effectiveFrom),
      includedServices: storePlanServices(undefined, selections),
    });
    await expect(
      f.service.createVersion(admin, {
        ...command,
        expectedVersionNo: 1,
        includedServices: [
          'RETURN_HANDLING',
          'RETURN_HANDLING',
          'PICK_PACK_ORDER',
        ],
      }),
    ).resolves.toEqual({ id });
    await expect(
      f.service.createVersion(admin, {
        ...command,
        expectedVersionNo: 1,
        includedServices: ['RETURN_HANDLING'],
      }),
    ).rejects.toMatchObject({ code: 'COMMERCIAL.PLAN_VERSION_STALE' });
    expect(f.create).not.toHaveBeenCalled();
  });
  it('creates a tagged version even when a matching legacy string happens to be a code', async () => {
    const f = fixture();
    f.latest.mockResolvedValue({
      ...command,
      id,
      versionNo: 1,
      monthlyFeeVnd: new Prisma.Decimal(command.monthlyFeeVnd),
      storageAllowanceM3: new Prisma.Decimal(command.storageAllowanceM3),
      effectiveFrom: new Date(command.effectiveFrom),
      includedServices: ['PICK_PACK_ORDER'],
    });
    await expect(
      f.service.createVersion(admin, {
        ...command,
        expectedVersionNo: 1,
        includedServices: ['PICK_PACK_ORDER'],
      }),
    ).resolves.toEqual({ id });
    expect(f.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ versionNo: 2 }),
    });
  });
  it.each(['5000000', '7000000', '8000000'])(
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
