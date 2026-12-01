import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type SellerContract } from '@prisma/client';

import { PrismaService } from '@orca/db';
import {
  decideOrcaDatabaseAction,
  orcaDatabaseContext,
  TenantManagementService,
  type AuthPrincipal,
} from '@orca/iam';
import { RealtimeEventBusPort } from '@orca/shared';
import { PrivateArtifactStorage } from '@orca/uploads';

import {
  normalizeIncomingSelectionForReplay,
  normalizeSelectionForPlan,
  readStoredAsnWarehouseSelection,
  sameWarehouseSelection,
  type SelectedWarehouseView,
  warehouseSelectionEnabled,
} from '../domain/asn-warehouse-selection';

import { commercialError } from '../domain/commercial.errors';
import {
  canonicalJson,
  effectivePlanWindow,
  isPublishedTariffEffective,
  latestSigningAgreement,
  publishedSigningAgreement,
  sha256,
} from '../domain/commercial.rules';
import {
  assertRegisteredBusinessProfile,
  normalizedBusinessProfile,
  wrappedContractText,
} from '../domain/contract-business-profile';
import type { SigningView } from '../domain/commercial.types';
import {
  readPlanServiceLabels,
  type PlanServiceLabels,
} from '../domain/plan-included-services';
import { ContractViewDto, type StartSigningDto } from '../dto/commercial.dto';
import { SignNowPort } from '../ports/signnow.port';

export function contractView(
  row: SellerContract,
  plan?: {
    name: string;
    monthlyFeeVnd: string;
    includedServiceLabels: PlanServiceLabels[];
  },
  selectedWarehouses?: SelectedWarehouseView[] | null,
): ContractViewDto {
  return {
    id: row.id,
    tenantId: row.tenantId,
    contractKind: row.contractKind,
    status: row.status,
    agreementVersionRef: row.agreementVersionRef,
    planVersionId: row.planVersionId,
    planName: plan?.name ?? null,
    monthlyFeeVnd: plan?.monthlyFeeVnd ?? null,
    ...(plan && { includedServiceLabels: plan.includedServiceLabels }),
    depositRequiredVnd: row.depositRequiredVnd.toFixed(0),
    creditLimitVnd: row.creditLimitVnd.toFixed(0),
    effectiveFrom: row.effectiveFrom.toISOString().slice(0, 10),
    version: row.version,
    hasSignedEvidence: Boolean(row.signedEvidenceKey),
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    confirmedAt: row.confirmedAt?.toISOString() ?? null,
    ...(selectedWarehouses !== undefined ? { selectedWarehouses } : {}),
  };
}

function ownSeller(actor: AuthPrincipal): string {
  if (
    actor.actorScope !== 'TENANT' ||
    actor.tenantId === null ||
    !actor.roles.includes('SELLER_OWNER')
  ) {
    throw commercialError(
      'SELLER_OWNER_REQUIRED',
      'Only the current Seller Owner can start this agreement.',
      'AUTHORIZATION',
    );
  }
  return actor.tenantId;
}

function canReplaceSigningRequest(row: {
  status: string;
  documentId: string | null;
  inviteId: string | null;
  attemptStartedAt: Date | null;
  leaseUntil: Date | null;
  errorCode: string | null;
}): boolean {
  return (
    !row.leaseUntil &&
    ((row.status === 'FAILED' &&
      !row.documentId &&
      !row.inviteId &&
      !row.attemptStartedAt) ||
      (row.status === 'CANCELLED' &&
        row.errorCode === 'COMMERCIAL.SIGNNOW_INVITES_CLOSED'))
  );
}

@Injectable()
export class SellerContractService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly signNow: SignNowPort,
    private readonly artifacts: PrivateArtifactStorage,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
    @Optional()
    private readonly config?: ConfigService,
  ) {}

  async startSigning(
    actor: AuthPrincipal,
    input: StartSigningDto,
    requestIp: string | undefined,
  ): Promise<SigningView> {
    const tenantId = ownSeller(actor);
    const businessProfile = input.businessProfile
      ? normalizedBusinessProfile(input.businessProfile)
      : null;
    const incomingSelection = normalizeIncomingSelectionForReplay(
      input.warehouseIds,
    );
    const context = orcaDatabaseContext(actor, 'contract.create', { tenantId });
    if (!this.signNow.isConfigured())
      throw commercialError(
        'SIGNNOW_NOT_CONFIGURED',
        'signNow API access is required for this agreement.',
        'DEPENDENCY_UNAVAILABLE',
      );
    const result = await this.prisma.withOrcaActor(context, async (tx) => {
      await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
      const replay = await tx.contractSigningRequest.findUnique({
        where: {
          tenantId_operationKey: { tenantId, operationKey: input.operationKey },
        },
        include: { contract: true },
      });
      if (replay) {
        const snapshotRecord =
          replay.snapshot &&
          typeof replay.snapshot === 'object' &&
          !Array.isArray(replay.snapshot)
            ? (replay.snapshot as Record<string, unknown>)
            : null;
        const previousProfile = snapshotRecord?.['businessProfile'] ?? null;
        const previousSelection =
          readStoredAsnWarehouseSelection(
            snapshotRecord?.['asnWarehouseSelection'],
          ) ??
          readStoredAsnWarehouseSelection(
            replay.contract.asnWarehouseSelection,
          );
        if (
          replay.contract.agreementId !== input.agreementId ||
          replay.contract.agreementVersionRef !== input.agreementVersionRef ||
          replay.createdByUserId !== actor.userId ||
          canonicalJson(previousProfile) !== canonicalJson(businessProfile) ||
          !sameWarehouseSelection(previousSelection, incomingSelection)
        )
          throw commercialError(
            'IDEMPOTENCY_CONFLICT',
            'This operation reference belongs to different agreement terms.',
          );
        return this.signingView(replay);
      }
      const owner = await tx.user.findFirst({
        where: {
          id: actor.userId,
          tenantId,
          status: 'ACTIVE',
          deletedAt: null,
        },
        select: { email: true, emailVerifiedAt: true },
      });
      const tenant = await tx.tenant.findUnique({
        where: { id: tenantId },
        select: {
          name: true,
          status: true,
          serviceStatus: true,
          currentContractId: true,
          deletedAt: true,
        },
      });
      if (
        !tenant ||
        tenant.deletedAt ||
        !owner?.emailVerifiedAt ||
        tenant.status !== 'ACTIVE'
      )
        throw commercialError(
          'SELLER_NOT_READY',
          'Verify your email and resolve account restrictions before signing.',
          'BUSINESS_RULE',
        );
      let canReplaceCurrent = false;
      if (
        tenant.currentContractId &&
        tenant.serviceStatus === 'PENDING_ACTIVATION'
      ) {
        await PrismaService.applyOrcaContext(
          tx,
          orcaDatabaseContext(actor, 'contract.read', { tenantId }),
        );
        const previousSigning = await tx.contractSigningRequest.findFirst({
          where: {
            tenantId,
            contractId: tenant.currentContractId,
            contract: { status: 'DRAFT', contractKind: 'STANDARD' },
          },
        });
        canReplaceCurrent = Boolean(
          previousSigning && canReplaceSigningRequest(previousSigning),
        );
      }
      if (
        tenant.serviceStatus !== 'PENDING_ACTIVATION' ||
        (tenant.currentContractId && !canReplaceCurrent)
      )
        throw commercialError(
          'CURRENT_CONTRACT_EXISTS',
          'Review the existing contract or request a plan change.',
        );
      await PrismaService.applyOrcaContext(
        tx,
        orcaDatabaseContext(actor, 'tariff.read'),
      );
      const agreement = await tx.commercialAgreement.findFirst({
        where: {
          id: input.agreementId,
          versionRef: input.agreementVersionRef,
          retiredAt: null,
        },
        include: {
          plan: { include: { orcaPlan: true } },
          serviceTariff: true,
          freightTariff: true,
        },
      });
      const now = new Date();
      const currentPlan = agreement
        ? await tx.servicePlanVersion.findFirst({
            where: {
              planId: agreement.plan.planId,
              ...effectivePlanWindow(now),
              agreements: { some: publishedSigningAgreement },
            },
            orderBy: { versionNo: 'desc' },
            select: {
              agreements: { ...latestSigningAgreement, select: { id: true } },
            },
          })
        : null;
      if (
        !agreement ||
        currentPlan?.agreements[0]?.id !== agreement.id ||
        !isPublishedTariffEffective(agreement.serviceTariff, now) ||
        !isPublishedTariffEffective(agreement.freightTariff, now) ||
        agreement.plan.orcaPlan.code === 'ENTERPRISE'
      )
        throw commercialError(
          'AGREEMENT_STALE',
          'These standard terms are no longer available. Reload the plan catalog.',
        );
      if (
        owner.email.toLowerCase() === agreement.providerOwnerEmail.toLowerCase()
      )
        throw commercialError(
          'SIGNNOW_SIGNER_IS_SENDER',
          'The Seller Owner must use a different identity from the signNow document sender.',
          'BUSINESS_RULE',
        );
      const adminSignerEmail = this.signNow.adminSignerEmail();
      if (
        !adminSignerEmail ||
        adminSignerEmail === owner.email.toLowerCase() ||
        !agreement.requiresAdminSignature ||
        agreement.adminSignerEmail !== adminSignerEmail
      )
        throw commercialError(
          'SIGNNOW_ADMIN_SIGNER_UNAVAILABLE',
          'Configure a separate ORCA representative and publish a two-role signing template.',
          'BUSINESS_RULE',
        );
      const contractId = randomUUID();
      if (
        agreement.compositionMode === 'BUSINESS_PROFILE_V1' &&
        !businessProfile
      )
        throw commercialError(
          'BUSINESS_PROFILE_REQUIRED',
          'Complete the contracting party information before preparing this agreement.',
          'VALIDATION',
        );
      if (
        agreement.compositionMode !== 'BUSINESS_PROFILE_V1' &&
        businessProfile
      )
        throw commercialError(
          'BUSINESS_PROFILE_UNSUPPORTED',
          'Reload the catalog to select an agreement that supports contracting party details.',
          'VALIDATION',
        );
      const selection = normalizeSelectionForPlan(
        input.warehouseIds,
        agreement.plan.orcaPlan.code,
        agreement.plan.warehouseAllowance,
        warehouseSelectionEnabled(this.config),
      );
      if (selection) {
        await PrismaService.applyOrcaContext(
          tx,
          orcaDatabaseContext(actor, 'warehouse.read'),
        );
        const activeWarehouses = await tx.warehouse.findMany({
          where: {
            id: { in: [...selection.warehouseIds] },
            ownershipScope: 'PLATFORM',
            status: 'ACTIVE',
            deletedAt: null,
          },
          select: { id: true },
        });
        if (activeWarehouses.length !== selection.warehouseIds.length) {
          throw commercialError(
            'INVALID_WAREHOUSE_SELECTION',
            'Choose only active ORCA warehouses.',
            'VALIDATION',
          );
        }
      }
      await PrismaService.applyOrcaContext(tx, context);
      if (businessProfile) {
        const contacts = await TenantManagementService.readRegisteredContacts(
          tx,
          tenantId,
        );
        assertRegisteredBusinessProfile(businessProfile, {
          name: tenant.name,
          ...contacts,
        });
      }
      const values = {
        seller_name: businessProfile?.legalName ?? tenant.name,
        agreement_version: agreement.versionRef,
        plan_name: agreement.plan.orcaPlan.name,
        monthly_fee_vnd: agreement.plan.monthlyFeeVnd.toFixed(0),
        deposit_required_vnd: agreement.depositRequiredVnd.toFixed(0),
        credit_limit_vnd: agreement.creditLimitVnd.toFixed(0),
        warehouse_allowance: String(agreement.plan.warehouseAllowance),
        sales_order_allowance: String(agreement.plan.salesOrderAllowance),
        contract_id: contractId,
        claim_cap_vnd: agreement.claimCapVnd.toFixed(0),
        storage_allowance_m3: agreement.plan.storageAllowanceM3.toString(),
        ...(businessProfile
          ? {
              seller_address: businessProfile.address,
              seller_registration_number:
                businessProfile.registrationNumber ??
                'Không khai báo mã số đăng ký kinh doanh',
              seller_representative_name: businessProfile.representativeName,
              seller_representative_title: businessProfile.representativeTitle,
              seller_authority_basis: businessProfile.authorityBasis,
              seller_phone: businessProfile.phone,
              seller_email: owner.email,
              prepared_on: now.toISOString().slice(0, 10),
              service_tariff_version: `${agreement.serviceTariff.code} v${agreement.serviceTariff.versionNo}`,
              freight_tariff_version: `${agreement.freightTariff.code} v${agreement.freightTariff.versionNo}`,
            }
          : {}),
      };
      const snapshot = {
        agreementId: agreement.id,
        versionRef: agreement.versionRef,
        planVersionId: agreement.planVersionId,
        serviceTariffVersionId: agreement.serviceTariffVersionId,
        freightTariffVersionId: agreement.freightTariffVersionId,
        templateHash: agreement.templateHash,
        providerOwnerEmail: agreement.providerOwnerEmail,
        adminSignerEmail,
        compositionMode: agreement.compositionMode,
        pdfTextSnapshot: true,
        staticPdfText: true,
        ...(businessProfile ? { businessProfile: { ...businessProfile } } : {}),
        ...(selection
          ? {
              asnWarehouseSelection: {
                version: selection.version,
                warehouseIds: [...selection.warehouseIds],
              },
            }
          : {}),
        values: businessProfile
          ? Object.fromEntries(
              Object.entries(values).map(([key, value]) => {
                if (typeof value !== 'string')
                  throw commercialError(
                    'SIGNNOW_SNAPSHOT_INVALID',
                    'A frozen contract value is missing.',
                    'VALIDATION',
                  );
                return [key, wrappedContractText(value)];
              }),
            )
          : values,
      };
      await tx.sellerContract.create({
        data: {
          id: contractId,
          tenantId,
          contractKind: 'STANDARD',
          agreementId: agreement.id,
          agreementVersionRef: agreement.versionRef,
          planVersionId: agreement.planVersionId,
          serviceTariffVersionId: agreement.serviceTariffVersionId,
          freightTariffVersionId: agreement.freightTariffVersionId,
          status: 'DRAFT',
          effectiveFrom: now,
          depositRequiredVnd: agreement.depositRequiredVnd,
          creditLimitVnd: agreement.creditLimitVnd,
          claimCapVnd: agreement.claimCapVnd,
          ...(selection
            ? {
                asnWarehouseSelection:
                  selection as unknown as Prisma.InputJsonValue,
              }
            : {}),
        },
      });
      const request = await tx.contractSigningRequest.create({
        data: {
          tenantId,
          contractId,
          createdByUserId: actor.userId,
          operationKey: input.operationKey,
          snapshot,
          snapshotHash: sha256(canonicalJson(snapshot)),
          signerEmail: owner.email,
          signerRole: agreement.signerRole,
          providerEnvironment: this.signNow.environment(),
          templateId: agreement.templateId,
          acceptanceIp: requestIp && isIP(requestIp) ? requestIp : null,
        },
      });
      await tx.tenant.update({
        where: { id: tenantId },
        data: {
          currentContractId: contractId,
          serviceVersion: { increment: 1 },
        },
      });
      await tx.outboxEvent.createMany({
        data: [
          {
            id: randomUUID(),
            tenantId,
            ownerScope: 'TENANT',
            aggregateType: 'contract',
            aggregateId: contractId,
            type: 'commercial.signing_requested',
            payload: {
              version: '1.0',
              requestId: request.id,
              contractId,
              tenantId,
            },
          },
        ],
      });
      return this.signingView(request);
    });
    void this.realtime?.publishWakeup('outbox_realtime').catch(() => undefined);
    void this.realtime
      ?.publishWakeup('commercial_signnow')
      .catch(() => undefined);
    return result;
  }

  async signingStatus(actor: AuthPrincipal, id: string): Promise<SigningView> {
    const row = await this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'contract.read'),
      (tx) =>
        tx.contractSigningRequest.findFirst({
          where: {
            id,
            ...(actor.tenantId ? { tenantId: actor.tenantId } : {}),
          },
        }),
    );
    if (!row)
      throw commercialError(
        'SIGNING_REQUEST_NOT_FOUND',
        'Signing request not found in the permitted seller scope.',
        'NOT_FOUND',
      );
    return this.signingView(row);
  }

  async signingSession(
    actor: AuthPrincipal,
    id: string,
  ): Promise<{ signingUrl: string; expiresInSeconds: number }> {
    if (actor.actorScope === 'PLATFORM' && actor.roles.includes('ORCA_ADMIN'))
      return this.adminSigningSession(actor, id);
    const tenantId = ownSeller(actor);
    const context = orcaDatabaseContext(actor, 'contract.read', { tenantId });
    const row = await this.prisma.withOrcaActor(context, (tx) =>
      tx.contractSigningRequest.findFirst({
        where: {
          id,
          tenantId,
          createdByUserId: actor.userId,
          status: 'IN_PROGRESS',
        },
      }),
    );
    if (
      !row ||
      !row.documentId ||
      !row.inviteId ||
      row.signerEmail !== actor.email ||
      row.providerEnvironment !== this.signNow.environment()
    )
      throw commercialError(
        'SIGNING_SESSION_UNAVAILABLE',
        'This signing session is not ready or belongs to a different current signer.',
      );
    const snapshot = row.snapshot;
    if (
      snapshot &&
      typeof snapshot === 'object' &&
      !Array.isArray(snapshot) &&
      typeof snapshot['adminSignerEmail'] === 'string'
    ) {
      if (sha256(canonicalJson(snapshot)) !== row.snapshotHash)
        throw commercialError(
          'SIGNING_SNAPSHOT_CHANGED',
          'The signing snapshot is inconsistent.',
        );
      const document = await this.signNow.getDocument(
        row.documentId,
        row.signerRole,
        true,
      );
      const ownerInvite = document.invites.find(
        (invite) =>
          invite.id === row.inviteId &&
          invite.roleId === document.roleId &&
          invite.email.toLowerCase() === row.signerEmail.toLowerCase(),
      );
      const adminInvite = document.invites.find(
        (invite) =>
          invite.roleId === document.adminRole?.id &&
          invite.email.toLowerCase() === snapshot['adminSignerEmail'],
      );
      if (
        document.name !== `ORCA-${row.id}` ||
        document.invites.length !== 2 ||
        !ownerInvite ||
        !adminInvite ||
        ownerInvite === adminInvite ||
        !['pending', 'fulfilled'].includes(ownerInvite.status) ||
        !['pending', 'fulfilled'].includes(adminInvite.status)
      )
        throw commercialError(
          'SIGNING_SESSION_UNAVAILABLE',
          'This signing session is not ready or belongs to a different current signer.',
        );
      if (ownerInvite.status === 'fulfilled') {
        throw adminInvite.status === 'pending'
          ? commercialError(
              'SIGNING_WAITING_FOR_ADMIN',
              'Your signature is recorded. The contract is now awaiting the ORCA signer.',
            )
          : commercialError(
              'SIGNING_WAITING_FOR_VERIFICATION',
              'Both parties signed. ORCA is verifying the contract.',
            );
      }
    }
    const signingUrl = await this.signNow.signingLink(
      row.documentId,
      row.inviteId,
    );
    const stillAllowed = await this.prisma.withOrcaActor(context, (tx) =>
      tx.contractSigningRequest.findFirst({
        where: {
          id,
          tenantId,
          createdByUserId: actor.userId,
          status: 'IN_PROGRESS',
        },
        select: { id: true },
      }),
    );
    if (!stillAllowed)
      throw commercialError(
        'SIGNING_SESSION_UNAVAILABLE',
        'The signing scope changed. Refresh this agreement.',
      );
    return { signingUrl, expiresInSeconds: 900 };
  }

  private async adminSigningSession(
    actor: AuthPrincipal,
    id: string,
  ): Promise<{ signingUrl: string; expiresInSeconds: number }> {
    const context = orcaDatabaseContext(actor, 'contract.read');
    const read = () =>
      this.prisma.withOrcaActor(context, (tx) =>
        tx.contractSigningRequest.findFirst({
          where: { id, status: 'IN_PROGRESS' },
        }),
      );
    const unavailable = (category: 'AUTHORIZATION' | 'CONFLICT' = 'CONFLICT') =>
      commercialError(
        'SIGNING_SESSION_UNAVAILABLE',
        'This signing session is not ready or belongs to a different current signer.',
        category,
      );
    const row = await read();
    const snapshot = row?.snapshot;
    if (
      !row ||
      !snapshot ||
      typeof snapshot !== 'object' ||
      Array.isArray(snapshot) ||
      sha256(canonicalJson(snapshot)) !== row.snapshotHash ||
      snapshot['adminSignerEmail'] !== actor.email.toLowerCase()
    )
      throw unavailable('AUTHORIZATION');
    if (
      !row.documentId ||
      !row.inviteId ||
      row.providerEnvironment !== this.signNow.environment()
    )
      throw unavailable();
    const document = await this.signNow.getDocument(
      row.documentId,
      row.signerRole,
      true,
    );
    const invite = document.invites.find(
      (item) =>
        item.roleId === document.adminRole?.id &&
        item.email.toLowerCase() === actor.email.toLowerCase(),
    );
    const ownerInvite = document.invites.find(
      (item) =>
        item.id === row.inviteId &&
        item.roleId === document.roleId &&
        item.email.toLowerCase() === row.signerEmail.toLowerCase(),
    );
    if (
      !invite ||
      !ownerInvite ||
      invite === ownerInvite ||
      !['pending', 'fulfilled'].includes(invite.status) ||
      !['pending', 'fulfilled'].includes(ownerInvite.status) ||
      document.name !== `ORCA-${row.id}` ||
      document.invites.length !== 2
    )
      throw unavailable();
    if (invite.status === 'fulfilled') {
      throw ownerInvite.status === 'pending'
        ? commercialError(
            'SIGNING_WAITING_FOR_OWNER',
            'Your ORCA signature is recorded. The contract is awaiting the Seller Owner signature.',
          )
        : commercialError(
            'SIGNING_WAITING_FOR_VERIFICATION',
            'Both parties signed. ORCA is verifying the contract.',
          );
    }
    const signingUrl = await this.signNow.signingLink(
      row.documentId,
      invite.id,
    );
    const current = await read();
    if (
      current?.documentId !== row.documentId ||
      current.inviteId !== row.inviteId ||
      current.snapshotHash !== row.snapshotHash
    )
      throw unavailable();
    return { signingUrl, expiresInSeconds: 900 };
  }

  async evidence(
    actor: AuthPrincipal,
    id: string,
    kind: 'signed' | 'history' | 'original',
  ): Promise<{ downloadUrl: string; expiresInSeconds: number }> {
    const row = await this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'contract.read'),
      (tx) =>
        tx.contractSigningRequest.findFirst({
          where: {
            id,
            ...(kind === 'original' ? {} : { status: 'COMPLETED' }),
            ...(actor.tenantId ? { tenantId: actor.tenantId } : {}),
          },
          select: {
            signedPdfKey: true,
            historyKey: true,
            originalPdfKey: true,
          },
        }),
    );
    const key =
      kind === 'original'
        ? row?.originalPdfKey
        : kind === 'signed'
          ? row?.signedPdfKey
          : row?.historyKey;
    if (!key)
      throw commercialError(
        'SIGNING_EVIDENCE_NOT_FOUND',
        'Verified signing evidence is not available in this scope.',
        'NOT_FOUND',
      );
    return this.artifacts.download(key);
  }

  async contractEvidence(
    actor: AuthPrincipal,
    id: string,
    targetTenantId?: string,
  ): Promise<{ downloadUrl: string; expiresInSeconds: number }> {
    const tenantId = actor.tenantId ?? targetTenantId;
    if (!tenantId)
      throw commercialError(
        'SELLER_TARGET_REQUIRED',
        'Choose an authorized seller.',
        'VALIDATION',
      );
    const row = await this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'contract.read', { tenantId }),
      (tx) =>
        tx.sellerContract.findFirst({
          where: {
            id,
            tenantId,
            OR: [
              { status: { not: 'DRAFT' } },
              ...(actor.actorScope === 'PLATFORM' &&
              actor.roles.includes('ORCA_ADMIN')
                ? [{ status: 'DRAFT', contractKind: 'CUSTOM' } as const]
                : []),
            ],
          },
          select: { signedEvidenceKey: true },
        }),
    );
    if (!row?.signedEvidenceKey)
      throw commercialError(
        'SIGNING_EVIDENCE_NOT_FOUND',
        'The signed PDF is unavailable.',
        'NOT_FOUND',
      );
    return this.artifacts.download(row.signedEvidenceKey);
  }

  async contracts(
    actor: AuthPrincipal,
    targetTenantId?: string,
  ): Promise<{
    contracts: ContractViewDto[];
    signingRequests: SigningView[];
    serviceStatus: string;
    serviceVersion: number;
    currentContractId: string | null;
    registeredBusinessProfile: {
      legalName: string;
      phone: string | null;
      registrationNumber: string | null;
    };
  }> {
    const tenantId = actor.tenantId ?? targetTenantId;
    if (!tenantId)
      throw commercialError(
        'SELLER_TARGET_REQUIRED',
        'Choose an authorized seller resource.',
        'VALIDATION',
      );
    return this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'contract.read', { tenantId }),
      async (tx) => {
        const tenant = await tx.tenant.findUnique({
          where: { id: tenantId },
          select: {
            name: true,
            serviceStatus: true,
            serviceVersion: true,
            currentContractId: true,
          },
        });
        if (!tenant)
          throw commercialError(
            'SELLER_NOT_FOUND',
            'Seller not found.',
            'NOT_FOUND',
          );
        const contacts = await TenantManagementService.readRegisteredContacts(
          tx,
          tenantId,
        );
        const contracts = await tx.sellerContract.findMany({
          where: { tenantId },
          orderBy: { createdAt: 'desc' },
          take: 50,
        });
        const signingRequests = await tx.contractSigningRequest.findMany({
          where: { tenantId },
          orderBy: { createdAt: 'desc' },
          take: 50,
        });
        await PrismaService.applyOrcaContext(
          tx,
          orcaDatabaseContext(actor, 'tariff.read'),
        );
        const plans = await tx.servicePlanVersion.findMany({
          where: { id: { in: contracts.map((row) => row.planVersionId) } },
          include: { orcaPlan: { select: { name: true } } },
        });
        const canReadWarehouses = decideOrcaDatabaseAction(
          actor,
          'warehouse.read',
        ).allowed;
        const selections = new Map(
          contracts.map((row) => [
            row.id,
            readStoredAsnWarehouseSelection(row.asnWarehouseSelection),
          ]),
        );
        const warehouseIds = canReadWarehouses
          ? [
              ...new Set(
                [...selections.values()].flatMap(
                  (selection) => selection?.warehouseIds ?? [],
                ),
              ),
            ]
          : [];
        const warehouseMap = new Map<string, SelectedWarehouseView>();
        if (warehouseIds.length > 0) {
          await PrismaService.applyOrcaContext(
            tx,
            orcaDatabaseContext(actor, 'warehouse.read'),
          );
          const warehouses = await tx.warehouse.findMany({
            where: {
              id: { in: warehouseIds },
              ownershipScope: 'PLATFORM',
            },
            select: {
              id: true,
              code: true,
              name: true,
              status: true,
              deletedAt: true,
            },
          });
          for (const w of warehouses) {
            warehouseMap.set(w.id, {
              id: w.id,
              code: w.code,
              name: w.name,
              isActive: w.status === 'ACTIVE' && w.deletedAt === null,
            });
          }
        }
        return {
          contracts: contracts.map((row) => {
            const plan = plans.find((item) => item.id === row.planVersionId);
            const selection = selections.get(row.id) ?? null;
            const selectedWarehouses = !canReadWarehouses
              ? undefined
              : selection === null
                ? null
                : selection.warehouseIds.map(
                    (id) =>
                      warehouseMap.get(id) ?? {
                        id,
                        code: id,
                        name: id,
                        isActive: false,
                      },
                  );
            return contractView(
              row,
              plan
                ? {
                    name: plan.orcaPlan.name,
                    monthlyFeeVnd: plan.monthlyFeeVnd.toFixed(0),
                    includedServiceLabels: readPlanServiceLabels(
                      plan.includedServices,
                    ),
                  }
                : undefined,
              selectedWarehouses,
            );
          }),
          signingRequests: signingRequests.map((row) => ({
            ...this.signingView(row),
            ...(actor.actorScope === 'TENANT' &&
            tenant.serviceStatus === 'PENDING_ACTIVATION' &&
            row.contractId === tenant.currentContractId &&
            contracts.some(
              (contract) =>
                contract.id === row.contractId &&
                contract.status === 'DRAFT' &&
                contract.contractKind === 'STANDARD',
            ) &&
            canReplaceSigningRequest(row)
              ? { canRestartSigning: true }
              : {}),
            ...(actor.actorScope === 'PLATFORM' &&
            actor.roles.includes('ORCA_ADMIN') &&
            row.status === 'IN_PROGRESS' &&
            !!row.snapshot &&
            typeof row.snapshot === 'object' &&
            !Array.isArray(row.snapshot) &&
            row.snapshot['adminSignerEmail'] === actor.email.toLowerCase()
              ? { canSignAsOrcaAdmin: true }
              : {}),
          })),
          serviceStatus: tenant.serviceStatus,
          serviceVersion: tenant.serviceVersion,
          currentContractId: tenant.currentContractId,
          registeredBusinessProfile: {
            legalName: tenant.name,
            phone: contacts.phone,
            registrationNumber: contacts.taxId,
          },
        };
      },
    );
  }

  private signingView(row: {
    id: string;
    contractId: string;
    status: string;
    errorCode: string | null;
    completedAt: Date | null;
    signedPdfKey: string | null;
    historyKey: string | null;
  }): SigningView {
    return {
      id: row.id,
      contractId: row.contractId,
      status: row.status,
      errorCode: row.errorCode,
      completedAt: row.completedAt?.toISOString() ?? null,
      hasEvidence: Boolean(row.signedPdfKey && row.historyKey),
    };
  }
}
