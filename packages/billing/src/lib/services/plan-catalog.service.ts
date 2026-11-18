import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import {
  orcaDatabaseContext,
  PlatformStaffService,
  type AuthPrincipal,
} from '@orca/iam';
import { PrivateArtifactStorage } from '@orca/uploads';

import { commercialError } from '../domain/commercial.errors';
import {
  DEFAULT_CREDIT_LIMIT_VND,
  DEFAULT_DEPOSIT_VND,
  canonicalJson,
  sha256,
  vnd,
} from '../domain/commercial.rules';
import type { PlanView } from '../domain/commercial.types';
import type {
  CreatePlanVersionDto,
  PublishAgreementDto,
} from '../dto/commercial.dto';
import { mockPaymentsEnabled } from './mock-onboarding-payment.service';
import { SignNowPort } from '../ports/signnow.port';
import { freightTariffSelector } from '../domain/freight-pricing';

export const COMMERCIAL_TEMPLATE_FIELDS = [
  'seller_name',
  'agreement_version',
  'plan_name',
  'monthly_fee_vnd',
  'deposit_required_vnd',
  'credit_limit_vnd',
  'warehouse_allowance',
  'sales_order_allowance',
  'contract_id',
  'claim_cap_vnd',
  'storage_allowance_m3',
] as const;

export const BUSINESS_PROFILE_TEMPLATE_FIELDS = [
  'seller_address',
  'seller_registration_number',
  'seller_representative_name',
  'seller_representative_title',
  'seller_authority_basis',
  'seller_phone',
  'seller_email',
  'prepared_on',
  'service_tariff_version',
  'freight_tariff_version',
] as const;

@Injectable()
export class PlanCatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signNow: SignNowPort,
    private readonly artifacts: PrivateArtifactStorage,
    private readonly config: ConfigService,
    private readonly platformStaff: PlatformStaffService,
  ) {}

  async preview(
    actor: AuthPrincipal,
    id: string,
  ): Promise<{ downloadUrl: string; expiresInSeconds: number }> {
    const agreement = await this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'tariff.read'),
      (tx) =>
        tx.commercialAgreement.findFirst({
          where: {
            id,
            retiredAt: null,
            plan: { orcaPlan: { code: { in: ['BASIC', 'STANDARD'] } } },
          },
          select: { originalPdfKey: true },
        }),
    );
    if (!agreement)
      throw commercialError(
        'AGREEMENT_STALE',
        'Reload the current standard terms before preview.',
      );
    return this.artifacts.download(agreement.originalPdfKey);
  }

  async agreementRates(
    actor: AuthPrincipal,
    id: string,
  ): Promise<{
    service: {
      code: string;
      versionNo: number;
      lines: {
        feeType: string;
        unit: string;
        lowerBound: string;
        upperBound: string | null;
        unitPriceVnd: string;
      }[];
    };
    freight: {
      code: string;
      versionNo: number;
      lines: {
        direction: string;
        laneCode: string;
        minWeightG: number;
        maxWeightG: number | null;
        basePriceVnd: string;
        stepWeightG: number;
        stepPriceVnd: string;
      }[];
    };
  }> {
    const catalog = await this.list(actor);
    if (!catalog.plans.some((plan) => plan.agreementId === id))
      throw commercialError(
        'AGREEMENT_STALE',
        'Reload the current standard terms before preview.',
      );
    const agreement = await this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'tariff.read'),
      (tx) =>
        tx.commercialAgreement.findFirst({
          where: { id, retiredAt: null },
          select: {
            serviceTariff: {
              select: {
                code: true,
                versionNo: true,
                lines: {
                  orderBy: [
                    { feeType: 'asc' },
                    { unit: 'asc' },
                    { lowerBound: 'asc' },
                  ],
                  select: {
                    feeType: true,
                    unit: true,
                    lowerBound: true,
                    upperBound: true,
                    unitPriceVnd: true,
                  },
                },
              },
            },
            freightTariff: {
              select: {
                code: true,
                versionNo: true,
                lines: {
                  orderBy: [
                    { direction: 'asc' },
                    { laneCode: 'asc' },
                    { minWeightG: 'asc' },
                  ],
                  select: {
                    direction: true,
                    laneCode: true,
                    minWeightG: true,
                    maxWeightG: true,
                    basePriceVnd: true,
                    stepWeightG: true,
                    stepPriceVnd: true,
                  },
                },
              },
            },
          },
        }),
    );
    if (!agreement?.serviceTariff || !agreement?.freightTariff)
      throw commercialError(
        'AGREEMENT_STALE',
        'Reload the current standard terms before preview.',
      );
    const { serviceTariff, freightTariff } = agreement;
    return {
      service: {
        ...serviceTariff,
        lines: serviceTariff.lines.map((line) => ({
          ...line,
          lowerBound: line.lowerBound.toString(),
          upperBound: line.upperBound?.toString() ?? null,
          unitPriceVnd: line.unitPriceVnd.toFixed(0),
        })),
      },
      freight: {
        ...freightTariff,
        lines: freightTariff.lines.map((line) => ({
          ...line,
          basePriceVnd: line.basePriceVnd.toFixed(0),
          stepPriceVnd: line.stepPriceVnd.toFixed(0),
        })),
      },
    };
  }

  async list(actor: AuthPrincipal): Promise<{
    plans: PlanView[];
    signingConfigured: boolean;
    mockPaymentsEnabled: boolean;
  }> {
    const now = new Date();
    const plans = await this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'tariff.read'),
      async (tx) => {
        const rows = await tx.servicePlanVersion.findMany({
          where: {
            effectiveFrom: { lte: now },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
            orcaPlan: {
              deletedAt: null,
              ...(actor.actorScope === 'TENANT'
                ? { code: { not: 'ENTERPRISE' } }
                : {}),
            },
          },
          orderBy: [{ orcaPlan: { code: 'asc' } }, { versionNo: 'desc' }],
          take: 100,
          include: {
            orcaPlan: true,
            agreements: {
              where: {
                retiredAt: null,
                requiresAdminSignature: true,
                adminSignerEmail: this.signNow.adminSignerEmail() ?? null,
              },
              orderBy: { publishedAt: 'desc' },
              take: 1,
            },
          },
        });
        const seen = new Set<string>();
        return rows
          .filter((row) => {
            if (seen.has(row.planId)) return false;
            seen.add(row.planId);
            return true;
          })
          .map((row) => ({
            id: row.id,
            planId: row.planId,
            code: row.orcaPlan.code,
            name: row.orcaPlan.name,
            versionNo: row.versionNo,
            monthlyFeeVnd: row.monthlyFeeVnd.toFixed(0),
            salesOrderAllowance: row.salesOrderAllowance,
            warehouseAllowance: row.warehouseAllowance,
            storageAllowanceM3: row.storageAllowanceM3.toString(),
            agreementId: row.agreements[0]?.id ?? null,
            agreementVersionRef: row.agreements[0]?.versionRef ?? null,
            requiresBusinessProfile:
              row.agreements[0]?.compositionMode === 'BUSINESS_PROFILE_V1',
            depositRequiredVnd:
              row.agreements[0]?.depositRequiredVnd.toFixed(0) ?? null,
            creditLimitVnd:
              row.agreements[0]?.creditLimitVnd.toFixed(0) ?? null,
          }));
      },
    );
    return {
      plans,
      signingConfigured:
        this.signNow.isConfigured() && Boolean(this.signNow.adminSignerEmail()),
      mockPaymentsEnabled: mockPaymentsEnabled(this.config),
    };
  }

  async createVersion(
    actor: AuthPrincipal,
    input: CreatePlanVersionDto,
  ): Promise<{ id: string }> {
    if (
      (input.code === 'BASIC' &&
        (input.monthlyFeeVnd !== '4000000' ||
          input.salesOrderAllowance !== 500 ||
          input.warehouseAllowance !== 1)) ||
      (input.code === 'STANDARD' &&
        (input.monthlyFeeVnd !== '12000000' ||
          input.salesOrderAllowance !== 1500 ||
          input.warehouseAllowance !== 3))
    ) {
      throw commercialError(
        'PLAN_DEFAULTS_MISMATCH',
        'Basic and Standard must match the approved published fees and allowances.',
        'BUSINESS_RULE',
      );
    }
    return this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'tariff.create'),
      async (tx) => {
        let plan = await tx.subscriptionPlan.findUnique({
          where: { code: input.code },
        });
        if (!plan)
          plan = await tx.subscriptionPlan.create({
            data: {
              code: input.code,
              name: input.name,
              orderQuota: input.salesOrderAllowance,
              apiCallQuota: 0,
            },
          });
        // Version numbering is serialized by the stable parent row; public historical versions remain immutable.
        await tx.$queryRaw`SELECT id FROM subscription_plans WHERE id=${plan.id}::uuid FOR UPDATE`;
        const latest = await tx.servicePlanVersion.findFirst({
          where: { planId: plan.id },
          orderBy: { versionNo: 'desc' },
        });
        if (
          latest &&
          (latest.versionNo === input.expectedVersionNo ||
            (latest.versionNo === input.expectedVersionNo + 1 &&
              latest.publishedByPlatformUserId === actor.userId)) &&
          latest.monthlyFeeVnd.equals(input.monthlyFeeVnd) &&
          latest.salesOrderAllowance === input.salesOrderAllowance &&
          latest.warehouseAllowance === input.warehouseAllowance &&
          latest.storageAllowanceM3.equals(input.storageAllowanceM3) &&
          latest.effectiveFrom.getTime() ===
            new Date(input.effectiveFrom).getTime() &&
          canonicalJson(latest.includedServices) ===
            canonicalJson(input.includedServices)
        )
          return { id: latest.id };
        if ((latest?.versionNo ?? 0) !== input.expectedVersionNo)
          throw commercialError(
            'PLAN_VERSION_STALE',
            'Reload the latest plan version before publishing another.',
          );
        const row = await tx.servicePlanVersion.create({
          data: {
            planId: plan.id,
            versionNo: (latest?.versionNo ?? 0) + 1,
            monthlyFeeVnd: vnd(input.monthlyFeeVnd),
            salesOrderAllowance: input.salesOrderAllowance,
            warehouseAllowance: input.warehouseAllowance,
            storageAllowanceM3: new Prisma.Decimal(input.storageAllowanceM3),
            includedServices: input.includedServices,
            effectiveFrom: new Date(input.effectiveFrom),
            publishedByPlatformUserId: actor.userId,
          },
        });
        return { id: row.id };
      },
    );
  }

  async publishedTerms(actor: AuthPrincipal): Promise<{
    plans: {
      id: string;
      name: string;
      code: string;
      versionNo: number;
      monthlyFeeVnd: string;
      warehouseAllowance: number;
      salesOrderAllowance: number;
      storageAllowanceM3: string;
      includedServices: string[];
      effectiveFrom: string;
      effectiveTo: string | null;
      publishedAgreementVersionRef: string | null;
      availableAgreementVersionRef: string | null;
    }[];
    serviceTariffs: {
      id: string;
      code: string;
      versionNo: number;
      effectiveFrom: Date;
      effectiveTo: Date | null;
    }[];
    freightTariffs: {
      id: string;
      code: string;
      versionNo: number;
      effectiveFrom: Date;
      effectiveTo: Date | null;
    }[];
  }> {
    const catalog = await this.list(actor);
    const availableAgreements = new Map(
      catalog.signingConfigured
        ? catalog.plans.map(
            (plan) => [plan.id, plan.agreementVersionRef] as const,
          )
        : [],
    );
    return this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'tariff.create'),
      async (tx) => {
        const plans = await tx.servicePlanVersion.findMany({
          orderBy: { createdAt: 'desc' },
          take: 100,
          include: {
            orcaPlan: { select: { name: true, code: true } },
            agreements: {
              where: { retiredAt: null, requiresAdminSignature: true },
              orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
              take: 1,
              select: { versionRef: true },
            },
          },
        });
        const serviceTariffs = await tx.serviceTariffVersion.findMany({
          where: { status: 'PUBLISHED' },
          orderBy: { effectiveFrom: 'desc' },
          take: 100,
          select: {
            id: true,
            code: true,
            versionNo: true,
            effectiveFrom: true,
            effectiveTo: true,
          },
        });
        const freightTariffs = await tx.sellerFreightTariffVersion.findMany({
          where: { status: 'PUBLISHED' },
          orderBy: { effectiveFrom: 'desc' },
          take: 100,
          select: {
            id: true,
            code: true,
            versionNo: true,
            effectiveFrom: true,
            effectiveTo: true,
          },
        });
        return {
          plans: plans.map((plan) => ({
            id: plan.id,
            name: plan.orcaPlan.name,
            code: plan.orcaPlan.code,
            versionNo: plan.versionNo,
            monthlyFeeVnd: plan.monthlyFeeVnd.toFixed(0),
            warehouseAllowance: plan.warehouseAllowance,
            salesOrderAllowance: plan.salesOrderAllowance,
            storageAllowanceM3: plan.storageAllowanceM3.toString(),
            includedServices: Array.isArray(plan.includedServices)
              ? plan.includedServices.filter(
                  (item): item is string => typeof item === 'string',
                )
              : [],
            effectiveFrom: plan.effectiveFrom.toISOString(),
            effectiveTo: plan.effectiveTo?.toISOString() ?? null,
            publishedAgreementVersionRef:
              plan.agreements[0]?.versionRef ?? null,
            availableAgreementVersionRef:
              availableAgreements.get(plan.id) ?? null,
          })),
          serviceTariffs,
          freightTariffs,
        };
      },
    );
  }

  async publishAgreement(
    actor: AuthPrincipal,
    input: PublishAgreementDto,
  ): Promise<{ id: string; versionRef: string }> {
    const context = orcaDatabaseContext(actor, 'tariff.create');
    const templateId =
      input.templateId ?? this.config.get<string>('SIGNNOW_TEMPLATE_ID');
    if (!templateId)
      throw commercialError(
        'SIGNNOW_TEMPLATE_REQUIRED',
        'Configure the selected signNow template ID.',
        'VALIDATION',
      );
    const terms = await this.prisma.withOrcaActor(context, async (tx) => {
      const plan = await tx.servicePlanVersion.findUnique({
        where: { id: input.planVersionId },
        include: { orcaPlan: { select: { code: true } } },
      });
      const service = await tx.serviceTariffVersion.findFirst({
        where: { id: input.serviceTariffVersionId, status: 'PUBLISHED' },
      });
      const freight = await tx.sellerFreightTariffVersion.findFirst({
        where: freightTariffSelector(input.freightTariffVersionId),
      });
      if (!plan || !service || !freight)
        throw commercialError(
          'PUBLISHED_TERMS_REQUIRED',
          'Select published plan and both tariff versions.',
          'BUSINESS_RULE',
        );
      if (!['BASIC', 'STANDARD'].includes(plan.orcaPlan.code))
        throw commercialError(
          'STANDARD_PLAN_REQUIRED',
          'Publish standard agreements only for Basic or Standard; use negotiated contracts for Enterprise.',
          'BUSINESS_RULE',
        );
      return { plan, service, freight };
    });
    const mode = input.compositionMode ?? 'EXISTING_FIELDS';
    if (mode === 'ORCA_REFERENCE_16_V1')
      throw commercialError(
        'SIGNNOW_TEMPLATE_INVALID',
        'Publish a two-role template with existing signature fields.',
        'BUSINESS_RULE',
      );
    const adminSignerEmail = this.signNow.adminSignerEmail();
    if (
      !adminSignerEmail ||
      !(await this.platformStaff.hasActiveAdminEmail(actor, adminSignerEmail))
    )
      throw commercialError(
        'SIGNNOW_ADMIN_SIGNER_UNAVAILABLE',
        'Configure an active ORCA Admin before publishing these terms.',
        'BUSINESS_RULE',
      );
    const template = await this.signNow.getDocument(
      templateId,
      input.signerRole,
      true,
    );
    if (
      template.requiredSignatureFieldIds.length === 0 ||
      !template.adminRole?.requiredSignatureFieldIds.length ||
      ![
        ...COMMERCIAL_TEMPLATE_FIELDS,
        ...(mode === 'BUSINESS_PROFILE_V1'
          ? BUSINESS_PROFILE_TEMPLATE_FIELDS
          : []),
      ].every((name) => template.fieldNames.includes(name))
    ) {
      throw commercialError(
        'SIGNNOW_TEMPLATE_FIELDS_MISSING',
        'Add both required signatures and commercial snapshot fields before publishing.',
        'BUSINESS_RULE',
      );
    }
    const pdf = await this.signNow.download(templateId, false, true);
    const id = randomUUID();
    const key = `commercial/agreements/${id}/original.pdf`;
    await this.artifacts.putImmutable(key, pdf, 'application/pdf');
    return this.prisma.withOrcaActor(context, async (tx) => {
      const row = await tx.commercialAgreement.create({
        data: {
          id,
          versionRef: input.versionRef,
          planVersionId: terms.plan.id,
          serviceTariffVersionId: terms.service.id,
          freightTariffVersionId: terms.freight.id,
          templateId,
          signerRole: input.signerRole,
          requiresAdminSignature: true,
          adminSignerEmail,
          providerOwnerEmail: template.ownerEmail,
          compositionMode: mode,
          templateHash: sha256(pdf),
          originalPdfKey: key,
          depositRequiredVnd: vnd(
            input.depositRequiredVnd ?? DEFAULT_DEPOSIT_VND,
          ),
          creditLimitVnd: vnd(input.creditLimitVnd ?? DEFAULT_CREDIT_LIMIT_VND),
          claimCapVnd: vnd(input.claimCapVnd),
          publishedAt: new Date(),
          publishedByPlatformUserId: actor.userId,
        },
      });
      return { id: row.id, versionRef: row.versionRef };
    });
  }
}
