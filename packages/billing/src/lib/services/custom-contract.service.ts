import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';

import { PrismaService } from '@orca/db';
import {
  buildOrcaContext,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import { RealtimeEventBusPort } from '@orca/shared';
import { PrivateArtifactStorage } from '@orca/uploads';

import { commercialError } from '../domain/commercial.errors';
import {
  DEFAULT_CREDIT_LIMIT_VND,
  DEFAULT_DEPOSIT_VND,
  canonicalJson,
  sha256,
  vnd,
} from '../domain/commercial.rules';
import type {
  CommercialVersionCommandDto,
  CreateCustomContractDto,
  CustomInquiryDto,
} from '../dto/commercial.dto';
import { contractView } from './seller-contract.service';
import { freightTariffSelector } from '../domain/freight-pricing';

function admin(actor: AuthPrincipal): void {
  if (actor.actorScope !== 'PLATFORM' || !actor.roles.includes('ORCA_ADMIN'))
    throw commercialError(
      'ADMIN_REQUIRED',
      'Only Admin may confirm negotiated custom contracts.',
      'AUTHORIZATION',
    );
}

@Injectable()
export class CustomContractService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly artifacts: PrivateArtifactStorage,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  async inquire(
    actor: AuthPrincipal,
    input: CustomInquiryDto,
  ): Promise<{ operationKey: string; submittedAt: string }> {
    if (
      !actor.tenantId ||
      actor.actorScope !== 'TENANT' ||
      !actor.roles.includes('SELLER_OWNER')
    )
      throw commercialError(
        'SELLER_OWNER_REQUIRED',
        'Only Seller Owner can submit a custom inquiry.',
        'AUTHORIZATION',
      );
    const tenantId = actor.tenantId;
    return this.prisma
      .withOrcaContext(
        buildOrcaContext(actor, 'workspace.update'),
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
          const key = `commercial.customInquiry.${input.operationKey}`;
          const existing = await tx.tenantSetting.findUnique({
            where: { tenantId_key: { tenantId, key } },
          });
          const hash = sha256(
            canonicalJson({ userId: actor.userId, message: input.message }),
          );
          if (existing) {
            let parsed: unknown;
            try {
              parsed = JSON.parse(existing.value) as unknown;
            } catch {
              throw commercialError(
                'INQUIRY_RECORD_INVALID',
                'The stored inquiry needs review.',
              );
            }
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
              throw commercialError(
                'INQUIRY_RECORD_INVALID',
                'The stored inquiry needs review.',
              );
            const saved = parsed as Record<string, unknown>;
            if (
              saved['hash'] !== hash ||
              typeof saved['submittedAt'] !== 'string'
            )
              throw commercialError(
                'IDEMPOTENCY_CONFLICT',
                'This inquiry reference has different content.',
              );
            return {
              operationKey: input.operationKey,
              submittedAt: saved['submittedAt'],
            };
          }
          const pending = await tx.tenantSetting.findFirst({
            where: {
              tenantId,
              key: { startsWith: 'commercial.customInquiry.' },
            },
            select: { key: true },
          });
          if (pending)
            throw commercialError(
              'CUSTOM_INQUIRY_PENDING',
              'A custom-plan inquiry is already awaiting ORCA review. Check your submitted requests.',
            );
          const tenant = await tx.tenant.findUnique({
            where: { id: tenantId },
            select: {
              currentContractId: true,
              serviceStatus: true,
              deletedAt: true,
            },
          });
          if (
            !tenant ||
            tenant.deletedAt ||
            tenant.currentContractId ||
            tenant.serviceStatus !== 'PENDING_ACTIVATION'
          )
            throw commercialError(
              'CUSTOM_CONTRACT_NOT_ELIGIBLE',
              'Use a pending seller without a current agreement.',
            );
          const submittedAt = new Date().toISOString();
          await tx.tenantSetting.create({
            data: {
              tenantId,
              key,
              value: JSON.stringify({
                version: '1.0',
                operationKey: input.operationKey,
                message: input.message,
                userId: actor.userId,
                hash,
                submittedAt,
              }),
            },
          });
          await PrismaService.applyOrcaContext(
            tx,
            orcaDatabaseContext(actor, 'contract.create'),
          );
          await tx.outboxEvent.createMany({
            data: [
              {
                id: randomUUID(),
                tenantId,
                ownerScope: 'TENANT',
                aggregateType: 'contract',
                aggregateId: input.operationKey,
                type: 'commercial.custom_inquiry_submitted',
                payload: {
                  version: '1.0',
                  tenantId,
                  operationKey: input.operationKey,
                  submittedAt,
                },
              },
            ],
          });
          return { operationKey: input.operationKey, submittedAt };
        },
      )
      .then((res) => {
        void this.realtime
          ?.publishWakeup('outbox_realtime')
          .catch(() => undefined);
        return res;
      });
  }

  async inquiries(
    actor: AuthPrincipal,
    targetTenantId?: string,
  ): Promise<{
    inquiries: { operationKey: string; message: string; submittedAt: string }[];
  }> {
    let tenantId: string;
    if (targetTenantId) {
      admin(actor);
      tenantId = targetTenantId;
    } else {
      if (
        !actor.tenantId ||
        actor.actorScope !== 'TENANT' ||
        !actor.roles.includes('SELLER_OWNER')
      )
        throw commercialError(
          'SELLER_OWNER_REQUIRED',
          'Only Seller Owner can read their custom inquiries.',
          'AUTHORIZATION',
        );
      tenantId = actor.tenantId;
    }
    return this.prisma.withOrcaContext(
      buildOrcaContext(actor, 'workspace.read', { tenantId }),
      async (tx) => {
        const rows = await tx.tenantSetting.findMany({
          where: { tenantId, key: { startsWith: 'commercial.customInquiry.' } },
          orderBy: { updatedAt: 'desc' },
          take: 20,
          select: { value: true },
        });
        const inquiries = rows.map((row) => {
          let value: unknown;
          try {
            value = JSON.parse(row.value) as unknown;
          } catch {
            throw commercialError(
              'INQUIRY_RECORD_INVALID',
              'The stored inquiry needs review.',
            );
          }
          if (
            !value ||
            typeof value !== 'object' ||
            Array.isArray(value) ||
            !('operationKey' in value) ||
            !('message' in value) ||
            !('submittedAt' in value) ||
            typeof value.operationKey !== 'string' ||
            typeof value.message !== 'string' ||
            typeof value.submittedAt !== 'string'
          )
            throw commercialError(
              'INQUIRY_RECORD_INVALID',
              'The stored inquiry needs review.',
            );
          return {
            operationKey: value.operationKey,
            message: value.message,
            submittedAt: value.submittedAt,
          };
        });
        return { inquiries };
      },
    );
  }

  async pendingInquirySellers(
    actor: AuthPrincipal,
    cursor?: string,
  ): Promise<{
    sellers: { id: string; name: string; stage: 'REQUESTED' | 'DRAFT' }[];
    nextCursor: string | null;
  }> {
    admin(actor);
    const take = 20;
    return this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'contract.read'),
      async (tx) => {
        const inquirySettings = await tx.tenantSetting.findMany({
          where: {
            key: { startsWith: 'commercial.customInquiry.' },
            deletedAt: null,
          },
          select: { tenantId: true },
          distinct: ['tenantId'],
        });

        const draftContracts = await tx.sellerContract.findMany({
          where: {
            contractKind: 'CUSTOM',
            status: 'DRAFT',
          },
          select: { tenantId: true },
          distinct: ['tenantId'],
        });

        const tenantIds = Array.from(
          new Set([
            ...inquirySettings.map((s) => s.tenantId),
            ...draftContracts.map((c) => c.tenantId),
          ]),
        );

        if (tenantIds.length === 0) {
          return { sellers: [], nextCursor: null };
        }

        const tenants = await tx.tenant.findMany({
          where: {
            id: { in: tenantIds },
            deletedAt: null,
            status: 'ACTIVE',
            serviceStatus: { in: ['PENDING_ACTIVATION', 'ACTIVE'] },
          },
          orderBy: { name: 'asc' },
          take: take + 1,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
          select: {
            id: true,
            name: true,
            orcaCurrentContract: {
              select: {
                id: true,
                status: true,
                contractKind: true,
              },
            },
          },
        });

        const hasMore = tenants.length > take;
        const page = hasMore ? tenants.slice(0, take) : tenants;
        const nextCursor = hasMore ? (page[page.length - 1]?.id ?? null) : null;

        const sellers = page.map((tenant) => {
          const isDraft =
            tenant.orcaCurrentContract?.contractKind === 'CUSTOM' &&
            tenant.orcaCurrentContract?.status === 'DRAFT';
          return {
            id: tenant.id,
            name: tenant.name,
            stage: isDraft ? ('DRAFT' as const) : ('REQUESTED' as const),
          };
        });

        return { sellers, nextCursor };
      },
    );
  }

  async create(
    actor: AuthPrincipal,
    tenantId: string,
    input: CreateCustomContractDto,
  ): Promise<ReturnType<typeof contractView>> {
    admin(actor);
    return this.prisma
      .withOrcaActor(
        orcaDatabaseContext(actor, 'contract.create', { tenantId }),
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
          const tenant = await tx.tenant.findUnique({
            where: { id: tenantId },
            select: {
              currentContractId: true,
              serviceStatus: true,
              deletedAt: true,
            },
          });
          if (
            !tenant ||
            tenant.deletedAt ||
            tenant.currentContractId ||
            tenant.serviceStatus !== 'PENDING_ACTIVATION'
          )
            throw commercialError(
              'CUSTOM_CONTRACT_NOT_ELIGIBLE',
              'Use a pending seller without a current agreement.',
            );
          await PrismaService.applyOrcaContext(
            tx,
            orcaDatabaseContext(actor, 'contract.read', { tenantId }),
          );
          const inquiry = await tx.tenantSetting.findFirst({
            where: {
              tenantId,
              key: { startsWith: 'commercial.customInquiry.' },
              deletedAt: null,
            },
            select: { id: true },
          });
          if (!inquiry)
            throw commercialError(
              'CUSTOM_INQUIRY_REQUIRED',
              'The Seller Owner must request a custom plan before ORCA can create the contract.',
            );
          await PrismaService.applyOrcaContext(
            tx,
            orcaDatabaseContext(actor, 'contract.create', { tenantId }),
          );
          const plan = await tx.servicePlanVersion.findUnique({
            where: { id: input.planVersionId },
            include: { orcaPlan: { select: { code: true, deletedAt: true } } },
          });
          if (
            plan &&
            (plan.orcaPlan.code !== 'ENTERPRISE' || plan.orcaPlan.deletedAt)
          )
            throw commercialError(
              'CUSTOM_PLAN_VERSION_REQUIRED',
              'Choose an Enterprise plan version for the negotiated agreement.',
              'BUSINESS_RULE',
            );
          const service = await tx.serviceTariffVersion.findFirst({
            where: { id: input.serviceTariffVersionId, status: 'PUBLISHED' },
          });
          const freight = await tx.sellerFreightTariffVersion.findFirst({
            where: freightTariffSelector(input.freightTariffVersionId),
          });
          if (!plan || !service || !freight)
            throw commercialError(
              'PUBLISHED_TERMS_REQUIRED',
              'Choose agreed plan and published tariff versions.',
              'BUSINESS_RULE',
            );
          const contract = await tx.sellerContract.create({
            data: {
              tenantId,
              contractKind: 'CUSTOM',
              agreementVersionRef: input.agreementVersionRef,
              planVersionId: plan.id,
              serviceTariffVersionId: service.id,
              freightTariffVersionId: freight.id,
              effectiveFrom: new Date(input.effectiveFrom),
              depositRequiredVnd: vnd(
                input.depositRequiredVnd ?? DEFAULT_DEPOSIT_VND,
              ),
              creditLimitVnd: vnd(
                input.creditLimitVnd ?? DEFAULT_CREDIT_LIMIT_VND,
              ),
              claimCapVnd: vnd(input.claimCapVnd),
              status: 'DRAFT',
            },
          });
          await tx.tenant.update({
            where: { id: tenantId },
            data: {
              currentContractId: contract.id,
              serviceVersion: { increment: 1 },
            },
          });
          return contractView(contract);
        },
      )
      .then((view) => {
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `custom-offer:${view.id}`,
            topic: 'commercial.custom_contract_offered',
            tenantId,
            payload: {
              tenantId,
              contractId: view.id,
              agreementVersionRef: view.agreementVersionRef,
            },
          })
          .catch(() => undefined);
        return view;
      });
  }

  async uploadSignedEvidence(
    actor: AuthPrincipal,
    tenantId: string,
    contractId: string,
    bytes: Uint8Array,
    expectedVersion: number,
  ): Promise<{ version: number }> {
    admin(actor);
    if (
      bytes.length > 20 * 1024 * 1024 ||
      Buffer.from(bytes.subarray(0, 5)).toString('ascii') !== '%PDF-'
    )
      throw commercialError(
        'PDF_REQUIRED',
        'Upload the fully signed custom agreement as a PDF under 20 MB.',
        'VALIDATION',
      );
    const context = orcaDatabaseContext(actor, 'contract.update', { tenantId });
    const permitted = await this.prisma.withOrcaActor(context, (tx) =>
      tx.sellerContract.findFirst({
        where: {
          id: contractId,
          tenantId,
          contractKind: 'CUSTOM',
          status: 'DRAFT',
          version: expectedVersion,
        },
        select: { id: true },
      }),
    );
    if (!permitted)
      throw commercialError(
        'CUSTOM_CONTRACT_STALE',
        'Refresh the negotiated contract before uploading evidence.',
      );
    const key = `tenants/${tenantId}/contracts/${contractId}/custom-signed-${sha256(bytes)}.pdf`;
    await this.artifacts.putImmutable(key, bytes, 'application/pdf');
    return this.prisma.withOrcaActor(context, async (tx) => {
      const changed = await tx.sellerContract.updateMany({
        where: {
          id: contractId,
          tenantId,
          contractKind: 'CUSTOM',
          status: 'DRAFT',
          version: expectedVersion,
        },
        data: { signedEvidenceKey: key, version: { increment: 1 } },
      });
      if (changed.count !== 1)
        throw commercialError(
          'CUSTOM_CONTRACT_STALE',
          'The negotiated contract changed during upload.',
        );
      return { version: expectedVersion + 1 };
    });
  }

  async confirm(
    actor: AuthPrincipal,
    tenantId: string,
    contractId: string,
    command: CommercialVersionCommandDto,
  ): Promise<ReturnType<typeof contractView>> {
    admin(actor);
    return this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'contract.update', { tenantId }),
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
        const tenant = await tx.tenant.findUnique({
          where: { id: tenantId },
          select: { currentContractId: true },
        });
        const contract = await tx.sellerContract.findFirst({
          where: { id: contractId, tenantId, contractKind: 'CUSTOM' },
        });
        if (!contract || tenant?.currentContractId !== contractId)
          throw commercialError(
            'CONTRACT_NOT_CURRENT',
            'This custom agreement is no longer current.',
          );
        if (
          contract.status === 'CONFIRMED' &&
          contract.version === command.expectedVersion + 1
        )
          return contractView(contract);
        if (
          contract.status !== 'DRAFT' ||
          contract.version !== command.expectedVersion ||
          !contract.signedEvidenceKey?.startsWith(
            `tenants/${tenantId}/contracts/${contractId}/custom-signed-`,
          )
        )
          throw commercialError(
            'SIGNED_CUSTOM_EVIDENCE_REQUIRED',
            'Upload the agreed signed PDF and refresh its version before confirmation.',
          );
        const saved = await tx.sellerContract.update({
          where: { id: contractId },
          data: {
            status: 'CONFIRMED',
            confirmedByPlatformUserId: actor.userId,
            confirmedAt: new Date(),
            version: { increment: 1 },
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
              type: 'commercial.invoice_requested',
              payload: {
                version: '1.0',
                tenantId,
                contractId,
                actorPlatformUserId: actor.userId,
                reason: command.reason,
              },
            },
          ],
        });
        return contractView(saved);
      },
    );
  }
}
