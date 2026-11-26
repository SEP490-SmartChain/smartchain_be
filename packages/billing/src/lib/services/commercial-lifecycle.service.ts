import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';
import {
  buildOrcaContext,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import { RealtimeEventBusPort } from '@orca/shared';

import {
  OPEN_ASN_STATUSES,
  normalizeIncomingSelectionForReplay,
  normalizeSelectionForPlan,
  readStoredAsnWarehouseSelection,
  sameWarehouseSelection,
  warehouseSelectionEnabled,
} from '../domain/asn-warehouse-selection';

import { commercialError } from '../domain/commercial.errors';
import {
  nextCycleDate,
  planChangeEffectiveAt,
} from '../domain/commercial.rules';
import { BillingClock } from './billing-clock';
import type {
  CommercialVersionCommandDto,
  RequestPlanChangeDto,
  ServiceStatusCommandDto,
} from '../dto/commercial.dto';
import { currentContractFunded } from './commercial-activation';
import {
  assertFinalObligations,
  closeoutReadiness,
} from './closeout-readiness';

@Injectable()
export class CommercialLifecycleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: BillingClock,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
    @Optional()
    private readonly config?: ConfigService,
  ) {}

  async finalizeClosure(
    actor: AuthPrincipal,
    tenantId: string,
    command: CommercialVersionCommandDto,
  ): Promise<{ contractId: string; status: string }> {
    if (actor.actorScope !== 'PLATFORM' || !actor.roles.includes('ORCA_ADMIN'))
      throw commercialError(
        'ADMIN_REQUIRED',
        'Only Admin may finalize contract closure.',
        'AUTHORIZATION',
      );
    return this.prisma
      .withOrcaActor(
        orcaDatabaseContext(actor, 'contract.update', { tenantId }),
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
          const tenant = await tx.tenant.findUnique({
            where: { id: tenantId },
            select: { currentContractId: true, serviceStatus: true },
          });
          const contract = tenant?.currentContractId
            ? await tx.sellerContract.findUnique({
                where: { id: tenant.currentContractId },
              })
            : null;
          if (
            contract?.status === 'TERMINATED' &&
            tenant?.serviceStatus === 'CLOSED' &&
            contract.version === command.expectedVersion + 1
          )
            return { contractId: contract.id, status: 'TERMINATED' };
          if (
            !contract ||
            contract.version !== command.expectedVersion ||
            contract.status !== 'TERMINATING' ||
            tenant?.serviceStatus !== 'SUSPENDED'
          )
            throw commercialError(
              'CLOSURE_STALE',
              'Refresh the current terminating contract before finalization.',
            );
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'seller-finance:' + tenantId},0))`;
          const readiness = await closeoutReadiness(tx, tenantId);
          assertFinalObligations(readiness);
          if (
            !readiness.operating_vnd.isZero() ||
            !readiness.deposit_vnd.isZero()
          )
            throw commercialError(
              'CLOSURE_SETTLEMENT_REMAINS',
              'Complete the evidenced final settlement before closure.',
              'BUSINESS_RULE',
            );
          await tx.sellerContract.update({
            where: { id: contract.id },
            data: { status: 'TERMINATED', version: { increment: 1 } },
          });
          await tx.tenant.update({
            where: { id: tenantId },
            data: { serviceStatus: 'CLOSED', serviceVersion: { increment: 1 } },
          });
          await tx.outboxEvent.createMany({
            data: [
              {
                id: randomUUID(),
                tenantId,
                ownerScope: 'TENANT',
                aggregateType: 'contract',
                aggregateId: contract.id,
                type: 'commercial.contract_closed',
                payload: {
                  version: '1.0',
                  tenantId,
                  contractId: contract.id,
                  actorPlatformUserId: actor.userId,
                  reason: command.reason,
                },
              },
            ],
          });
          return { contractId: contract.id, status: 'TERMINATED' };
        },
      )
      .then((res) => {
        void this.realtime
          ?.publishWakeup('outbox_realtime')
          .catch(() => undefined);
        return res;
      });
  }

  async setService(
    actor: AuthPrincipal,
    tenantId: string,
    command: ServiceStatusCommandDto,
  ): Promise<{ serviceStatus: string; serviceVersion: number }> {
    if (actor.actorScope !== 'PLATFORM' || !actor.roles.includes('ORCA_ADMIN'))
      throw commercialError(
        'ADMIN_REQUIRED',
        'Only Admin may suspend or reactivate service.',
        'AUTHORIZATION',
      );
    return this.prisma
      .withOrcaActor(
        orcaDatabaseContext(actor, 'contract.update', { tenantId }),
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
          const tenant = await tx.tenant.findUnique({
            where: { id: tenantId },
            select: { serviceStatus: true, serviceVersion: true },
          });
          if (!tenant || tenant.serviceVersion !== command.expectedVersion)
            throw commercialError(
              'SERVICE_STALE',
              'Reload the current service version before changing its state.',
            );
          if (tenant.serviceStatus === command.status)
            return {
              serviceStatus: tenant.serviceStatus,
              serviceVersion: tenant.serviceVersion,
            };
          if (
            !['ACTIVE', 'SUSPENDED'].includes(tenant.serviceStatus) &&
            !(
              tenant.serviceStatus === 'PENDING_ACTIVATION' &&
              command.status === 'ACTIVE'
            )
          )
            throw commercialError(
              'SERVICE_TRANSITION_INVALID',
              'This seller is not eligible for suspension or reactivation.',
            );
          if (command.status === 'ACTIVE') {
            await PrismaService.applyOrcaContext(
              tx,
              orcaDatabaseContext(actor, 'finance.read', { tenantId }),
            );
            // Payment posting never reactivates an Admin suspension.
            const ready = await currentContractFunded(
              tx,
              tenantId,
              this.clock.now(),
            );
            if (!ready)
              throw commercialError(
                'ACTIVATION_REQUIREMENTS_UNMET',
                'Verify the current owner, contract and both initial payment components before reactivation.',
                'BUSINESS_RULE',
              );
            await PrismaService.applyOrcaContext(
              tx,
              orcaDatabaseContext(actor, 'contract.update', { tenantId }),
            );
          }
          await tx.tenant.update({
            where: { id: tenantId },
            data: {
              serviceStatus: command.status,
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
                aggregateId: tenantId,
                type: 'commercial.service_status_changed',
                payload: {
                  version: '1.0',
                  tenantId,
                  status: command.status,
                  actorPlatformUserId: actor.userId,
                  reason: command.reason,
                  previousServiceVersion: tenant.serviceVersion,
                },
              },
            ],
          });
          return {
            serviceStatus: command.status,
            serviceVersion: tenant.serviceVersion + 1,
          };
        },
      )
      .then((res) => {
        void this.realtime
          ?.publishWakeup('outbox_realtime')
          .catch(() => undefined);
        return res;
      });
  }

  async requestPlanChange(
    actor: AuthPrincipal,
    input: RequestPlanChangeDto,
  ): Promise<{ id: string; status: string; effectiveOn: string }> {
    if (
      actor.actorScope !== 'TENANT' ||
      !actor.tenantId ||
      !actor.roles.includes('SELLER_OWNER')
    )
      throw commercialError(
        'SELLER_OWNER_REQUIRED',
        'Only Seller Owner may request a plan change.',
        'AUTHORIZATION',
      );
    const tenantId = actor.tenantId;
    const incomingSelection = normalizeIncomingSelectionForReplay(
      input.warehouseIds,
    );
    return this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'contract.create'),
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
        const replay = await tx.sellerPlanChange.findUnique({
          where: {
            tenantId_operationKey: {
              tenantId,
              operationKey: input.operationKey,
            },
          },
        });
        if (replay) {
          if (
            replay.planVersionId !== input.planVersionId ||
            replay.requestedByUserId !== actor.userId ||
            !sameWarehouseSelection(
              readStoredAsnWarehouseSelection(replay.asnWarehouseSelection),
              incomingSelection,
            )
          )
            throw commercialError(
              'IDEMPOTENCY_CONFLICT',
              'This plan-change reference has different content.',
            );
          return {
            id: replay.id,
            status: replay.status,
            effectiveOn: replay.effectiveOn.toISOString().slice(0, 10),
          };
        }
        const now = this.clock.now();
        const tenant = await tx.tenant.findUnique({
          where: { id: tenantId },
          select: { currentContractId: true, serviceStatus: true },
        });
        const contract = tenant?.currentContractId
          ? await tx.sellerContract.findUnique({
              where: { id: tenant.currentContractId },
            })
          : null;
        if (
          !contract ||
          tenant?.serviceStatus !== 'ACTIVE' ||
          !['ACCEPTED', 'CONFIRMED'].includes(contract.status)
        )
          throw commercialError(
            'ACTIVE_CONTRACT_REQUIRED',
            'Plan changes require the current active contract.',
          );
        if (contract.version !== input.expectedVersion)
          throw commercialError(
            'CONTRACT_STALE',
            'Refresh the contract before changing its plan.',
          );
        await PrismaService.applyOrcaContext(
          tx,
          orcaDatabaseContext(actor, 'tariff.read'),
        );
        const plan = await tx.servicePlanVersion.findFirst({
          where: {
            id: input.planVersionId,
            orcaPlan: { code: { in: ['BASIC', 'STANDARD'] } },
            effectiveFrom: { lte: now },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
          },
          include: { orcaPlan: { select: { code: true } } },
        });
        if (!plan)
          throw commercialError(
            'PLAN_NOT_FOUND',
            'Choose a published effective plan.',
            'NOT_FOUND',
          );
        await PrismaService.applyOrcaContext(
          tx,
          orcaDatabaseContext(actor, 'contract.create'),
        );
        if (
          await tx.sellerPlanChange.findFirst({
            where: {
              tenantId,
              contractId: contract.id,
              status: { in: ['REQUESTED', 'SCHEDULED'] },
            },
          })
        )
          throw commercialError(
            'PLAN_CHANGE_PENDING',
            'There is already a pending change for this contract.',
          );
        const priorSelectionChange =
          readStoredAsnWarehouseSelection(contract.asnWarehouseSelection) !==
          null
            ? null
            : await tx.sellerPlanChange.findFirst({
                where: {
                  tenantId,
                  contractId: contract.id,
                  status: 'APPLIED',
                  asnWarehouseSelection: { not: Prisma.AnyNull },
                },
                select: { id: true, asnWarehouseSelection: true },
              });
        const hasExistingSelection =
          readStoredAsnWarehouseSelection(contract.asnWarehouseSelection) !==
            null ||
          readStoredAsnWarehouseSelection(
            priorSelectionChange?.asnWarehouseSelection,
          ) !== null;
        const selection = normalizeSelectionForPlan(
          input.warehouseIds,
          plan.orcaPlan.code,
          plan.warehouseAllowance,
          warehouseSelectionEnabled(this.config) || hasExistingSelection,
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
        // Authorized quota read model: count seller stock-bearing warehouses, never warehouse ownership/assignments.
        await PrismaService.applyOrcaContext(
          tx,
          buildOrcaContext(actor, 'inventory.read'),
        );
        const occupancy = await tx.inventoryStock.groupBy({
          by: ['warehouseId'],
          where: { tenantId, onHandQty: { gt: 0 } },
        });
        if (occupancy.length > plan.warehouseAllowance)
          throw commercialError(
            'DOWNGRADE_OCCUPANCY_EXCEEDED',
            'Withdraw stock from excess warehouses before requesting this downgrade.',
            'BUSINESS_RULE',
          );
        await PrismaService.applyOrcaContext(
          tx,
          orcaDatabaseContext(actor, 'asn.read'),
        );
        const openAsns = await tx.inboundShipment.groupBy({
          by: ['warehouseId'],
          where: {
            tenantId,
            status: { in: [...OPEN_ASN_STATUSES] },
          },
        });
        const requiredIds = new Set([
          ...occupancy.map((item) => item.warehouseId),
          ...openAsns.map((item) => item.warehouseId),
        ]);
        if (selection) {
          const missing = [...requiredIds].filter(
            (id) => !selection.warehouseIds.includes(id),
          );
          if (missing.length > 0) {
            throw commercialError(
              'WAREHOUSE_SELECTION_REQUIRED_IN_USE',
              'Keep all warehouses that still have stock on hand or open submitted ASNs.',
              'BUSINESS_RULE',
            );
          }
        } else if (requiredIds.size > plan.warehouseAllowance) {
          throw commercialError(
            'DOWNGRADE_OCCUPANCY_EXCEEDED',
            'Withdraw stock from excess warehouses before requesting this downgrade.',
            'BUSINESS_RULE',
          );
        }
        await PrismaService.applyOrcaContext(
          tx,
          orcaDatabaseContext(actor, 'contract.create'),
        );
        const row = await tx.sellerPlanChange.create({
          data: {
            tenantId,
            contractId: contract.id,
            planVersionId: plan.id,
            requestedByUserId: actor.userId,
            effectiveOn: nextCycleDate(now),
            operationKey: input.operationKey,
            status: 'REQUESTED',
            ...(selection
              ? {
                  asnWarehouseSelection:
                    selection as unknown as Prisma.InputJsonValue,
                }
              : {}),
          },
        });
        await tx.outboxEvent.createMany({
          data: [
            {
              id: randomUUID(),
              tenantId,
              ownerScope: 'TENANT',
              aggregateType: 'contract',
              aggregateId: contract.id,
              type: 'commercial.plan_change_requested',
              payload: {
                version: '1.0',
                tenantId,
                contractId: contract.id,
                changeId: row.id,
                effectiveOn: row.effectiveOn.toISOString(),
              },
            },
          ],
        });
        return {
          id: row.id,
          status: row.status,
          effectiveOn: row.effectiveOn.toISOString().slice(0, 10),
        };
      },
    );
  }

  async schedulePlanChange(
    actor: AuthPrincipal,
    tenantId: string,
    id: string,
  ): Promise<{ id: string; status: string; effectiveOn: string }> {
    if (actor.actorScope !== 'PLATFORM' || !actor.roles.includes('ORCA_ADMIN'))
      throw commercialError(
        'ADMIN_REQUIRED',
        'Only Admin may schedule a plan change.',
        'AUTHORIZATION',
      );
    return this.prisma
      .withOrcaActor(
        orcaDatabaseContext(actor, 'contract.update', { tenantId }),
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
          const change = await tx.sellerPlanChange.findFirst({
            where: { id, tenantId },
          });
          const tenant = await tx.tenant.findUnique({
            where: { id: tenantId },
            select: { currentContractId: true, serviceStatus: true },
          });
          if (!change || change.contractId !== tenant?.currentContractId)
            throw commercialError(
              'PLAN_CHANGE_NOT_CURRENT',
              'This request is not for the current contract.',
            );
          if (change.status === 'SCHEDULED' || change.status === 'APPLIED')
            return {
              id,
              status: change.status,
              effectiveOn: change.effectiveOn.toISOString().slice(0, 10),
            };
          const contract = await tx.sellerContract.findUnique({
            where: { id: change.contractId },
          });
          if (
            change.status !== 'REQUESTED' ||
            planChangeEffectiveAt(change.effectiveOn) <= this.clock.now() ||
            tenant?.serviceStatus !== 'ACTIVE' ||
            !contract ||
            !['ACCEPTED', 'CONFIRMED'].includes(contract.status)
          )
            throw commercialError(
              'PLAN_CHANGE_STALE',
              'Submit a new request for the next billing period.',
            );
          await tx.sellerPlanChange.update({
            where: { id },
            data: { status: 'SCHEDULED' },
          });
          await tx.outboxEvent.createMany({
            data: [
              {
                id: randomUUID(),
                tenantId,
                ownerScope: 'TENANT',
                aggregateType: 'contract',
                aggregateId: change.contractId,
                type: 'commercial.plan_change_due',
                availableAt: planChangeEffectiveAt(change.effectiveOn),
                payload: {
                  version: '1.0',
                  tenantId,
                  contractId: change.contractId,
                  changeId: id,
                },
              },
            ],
          });
          return {
            id,
            status: 'SCHEDULED',
            effectiveOn: change.effectiveOn.toISOString().slice(0, 10),
          };
        },
      )
      .then((res) => {
        void this.realtime
          ?.emitDomainSignal({
            dedupKey: `plan-change-scheduled:${res.id}`,
            topic: 'commercial.plan_change_scheduled',
            tenantId,
            payload: {
              tenantId,
              changeId: res.id,
              effectiveOn: res.effectiveOn,
            },
          })
          .catch(() => undefined);
        void this.realtime
          ?.publishWakeup('outbox_realtime')
          .catch(() => undefined);
        return res;
      });
  }

  async rejectPlanChange(
    actor: AuthPrincipal,
    tenantId: string,
    id: string,
    command: CommercialVersionCommandDto,
  ): Promise<{ id: string; status: string; effectiveOn: string }> {
    if (actor.actorScope !== 'PLATFORM' || !actor.roles.includes('ORCA_ADMIN'))
      throw commercialError(
        'ADMIN_REQUIRED',
        'Only Admin may reject a plan change.',
        'AUTHORIZATION',
      );
    return this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'contract.update', { tenantId }),
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
        const change = await tx.sellerPlanChange.findFirst({
          where: { id, tenantId },
        });
        const tenant = await tx.tenant.findUnique({
          where: { id: tenantId },
          select: { currentContractId: true },
        });
        if (!change || change.contractId !== tenant?.currentContractId)
          throw commercialError(
            'PLAN_CHANGE_NOT_CURRENT',
            'This request is not for the current contract.',
          );
        const result = {
          id,
          status: 'REJECTED',
          effectiveOn: change.effectiveOn.toISOString().slice(0, 10),
        };
        if (change.status === 'REJECTED') return result;
        const contract = await tx.sellerContract.findUnique({
          where: { id: change.contractId },
        });
        if (
          change.status !== 'REQUESTED' ||
          contract?.version !== command.expectedVersion
        )
          throw commercialError(
            'PLAN_CHANGE_STALE',
            'Refresh the current request before rejecting it.',
          );
        await tx.sellerPlanChange.update({
          where: { id },
          data: { status: 'REJECTED' },
        });
        await tx.outboxEvent.createMany({
          data: [
            {
              id: randomUUID(),
              tenantId,
              ownerScope: 'TENANT',
              aggregateType: 'contract',
              aggregateId: change.contractId,
              type: 'commercial.plan_change_rejected',
              payload: {
                version: '1.0',
                tenantId,
                contractId: change.contractId,
                changeId: id,
                actorPlatformUserId: actor.userId,
                reason: command.reason,
              },
            },
          ],
        });
        return result;
      },
    );
  }

  async requestClosure(
    actor: AuthPrincipal,
    command: CommercialVersionCommandDto,
  ): Promise<{ contractId: string; status: string }> {
    if (
      actor.actorScope !== 'TENANT' ||
      !actor.tenantId ||
      !actor.roles.includes('SELLER_OWNER')
    )
      throw commercialError(
        'SELLER_OWNER_REQUIRED',
        'Only Seller Owner may request closure.',
        'AUTHORIZATION',
      );
    const tenantId = actor.tenantId;
    return this.prisma
      .withOrcaActor(
        orcaDatabaseContext(actor, 'contract.update'),
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
          const tenant = await tx.tenant.findUnique({
            where: { id: tenantId },
            select: { currentContractId: true },
          });
          const contract = tenant?.currentContractId
            ? await tx.sellerContract.findUnique({
                where: { id: tenant.currentContractId },
              })
            : null;
          if (!contract)
            throw commercialError(
              'CONTRACT_NOT_FOUND',
              'No current contract was found.',
              'NOT_FOUND',
            );
          if (contract.status === 'TERMINATING')
            return { contractId: contract.id, status: contract.status };
          if (
            !['ACCEPTED', 'CONFIRMED'].includes(contract.status) ||
            contract.version !== command.expectedVersion
          )
            throw commercialError(
              'CONTRACT_STALE',
              'Refresh the current contract before requesting final settlement.',
            );
          await tx.sellerContract.update({
            where: { id: contract.id },
            data: {
              status: 'TERMINATING',
              closureRequestedAt: this.clock.now(),
              version: { increment: 1 },
            },
          });
          await tx.tenant.update({
            where: { id: tenantId },
            data: {
              serviceStatus: 'SUSPENDED',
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
                aggregateId: contract.id,
                type: 'commercial.closure_requested',
                payload: {
                  version: '1.0',
                  tenantId,
                  contractId: contract.id,
                  reason: command.reason,
                },
              },
            ],
          });
          return { contractId: contract.id, status: 'TERMINATING' };
        },
      )
      .then((res) => {
        void this.realtime
          ?.publishWakeup('outbox_realtime')
          .catch(() => undefined);
        return res;
      });
  }
}
