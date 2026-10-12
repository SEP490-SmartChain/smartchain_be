import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@smartchain/db';
import {
  buildOrcaContext,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@smartchain/iam';

import { commercialError } from '../domain/commercial.errors';
import { nextCycleDate } from '../domain/commercial.rules';
import type {
  CommercialVersionCommandDto,
  RequestPlanChangeDto,
  ServiceStatusCommandDto,
} from '../dto/commercial.dto';
import { currentContractFunded } from './commercial-activation';

@Injectable()
export class CommercialLifecycleService {
  constructor(private readonly prisma: PrismaService) {}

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
    return this.prisma.withOrcaActor(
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
          !contract ||
          contract.version !== command.expectedVersion ||
          contract.status !== 'TERMINATING' ||
          tenant?.serviceStatus !== 'SUSPENDED'
        )
          throw commercialError(
            'CLOSURE_STALE',
            'Refresh the current terminating contract before finalization.',
          );
        const stock = await tx.inventoryStock.count({
          where: {
            tenantId,
            OR: [{ onHandQty: { gt: 0 } }, { reservedQty: { gt: 0 } }],
          },
        });
        const reservations = await tx.inventoryReservation.count({
          where: { tenantId, status: { in: ['ACTIVE', 'PICK_ASSIGNED'] } },
        });
        if (stock || reservations)
          throw commercialError(
            'CLOSURE_STOCK_REMAINS',
            'Withdraw all physical stock and resolve active reservations before closure.',
            'BUSINESS_RULE',
          );
        const orders = await tx.order.count({
          where: {
            tenantId,
            status: { notIn: ['DELIVERED', 'RETURNED', 'CANCELLED', 'FAILED'] },
          },
        });
        const inbound = await tx.inboundShipment.count({
          where: { tenantId, status: { notIn: ['COMPLETED', 'CANCELLED'] } },
        });
        const returns = await tx.returnOrder.count({
          where: { tenantId, status: { not: 'COMPLETED' } },
        });
        if (orders || inbound || returns)
          throw commercialError(
            'CLOSURE_WORK_REMAINS',
            'Complete accepted orders, inbound shipments and returns before closure.',
            'BUSINESS_RULE',
          );
        const claims = await tx.claim.count({
          where: {
            tenantId,
            status: { in: ['OPEN', 'INVESTIGATING', 'APPROVED'] },
          },
        });
        const disputes = await tx.payoutDispute.count({
          where: { tenantId, status: 'OPEN' },
        });
        const carrierDisputes = await tx.disputeTicket.count({
          where: { tenantId, status: { in: ['OPEN', 'IN_PROGRESS'] } },
        });
        if (claims || disputes || carrierDisputes)
          throw commercialError(
            'CLOSURE_DISPUTES_REMAIN',
            'Resolve pending claims and disputes before closure.',
            'BUSINESS_RULE',
          );
        const drafts = await tx.invoice.count({
          where: { tenantId, status: 'DRAFT' },
        });
        const unbilled = await tx.billableEvent.count({
          where: { tenantId, orcaInvoiceLineBillableEventId: { none: {} } },
        });
        const obligations = await tx.paymentObligation.findMany({
          where: { tenantId, status: { not: 'CANCELLED' } },
          include: {
            orcaPaymentAllocationPaymentObligationId: {
              include: { orcaPaymentTransaction: { select: { status: true } } },
            },
          },
        });
        const unpaid = obligations.some((item) =>
          item.orcaPaymentAllocationPaymentObligationId
            .filter(
              (allocation) =>
                allocation.orcaPaymentTransaction.status === 'VERIFIED',
            )
            .reduce(
              (sum, allocation) => sum.plus(allocation.amountVnd),
              new Prisma.Decimal(0),
            )
            .lessThan(item.amountDueVnd),
        );
        const pendingReceipts = await tx.paymentTransaction.count({
          where: { tenantId, status: { in: ['PENDING', 'VERIFYING'] } },
        });
        const transfers = await tx.payoutTransfer.count({
          where: { tenantId, status: 'PREPARED' },
        });
        const statements = await tx.payoutStatement.count({
          where: { tenantId, status: { not: 'PAID' } },
        });
        const balances = await tx.sellerLedgerEntry.groupBy({
          by: ['accountKind'],
          where: { tenantId },
          _sum: { signedAmountVnd: true },
        });
        if (
          drafts ||
          unbilled ||
          unpaid ||
          pendingReceipts ||
          transfers ||
          statements ||
          balances.some(
            (balance) =>
              balance._sum.signedAmountVnd &&
              !balance._sum.signedAmountVnd.isZero(),
          )
        )
          throw commercialError(
            'CLOSURE_SETTLEMENT_REMAINS',
            'Issue final charges and complete evidenced settlement, deposit refund and operating payout before closure.',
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
    );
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
    return this.prisma.withOrcaActor(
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
          const ready = await currentContractFunded(tx, tenantId, new Date());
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
    );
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
    return this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'contract.create'),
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
          !contract ||
          tenant?.serviceStatus !== 'ACTIVE' ||
          !['ACCEPTED', 'CONFIRMED'].includes(contract.status)
        )
          throw commercialError(
            'ACTIVE_CONTRACT_REQUIRED',
            'Plan changes require the current active contract.',
          );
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
            replay.contractId !== contract.id ||
            replay.planVersionId !== input.planVersionId ||
            replay.requestedByUserId !== actor.userId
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
        if (contract.version !== input.expectedVersion)
          throw commercialError(
            'CONTRACT_STALE',
            'Refresh the contract before changing its plan.',
          );
        const plan = await tx.servicePlanVersion.findFirst({
          where: {
            id: input.planVersionId,
            orcaPlan: { code: { in: ['BASIC', 'STANDARD'] } },
            effectiveFrom: { lte: new Date() },
            OR: [{ effectiveTo: null }, { effectiveTo: { gt: new Date() } }],
          },
        });
        if (!plan)
          throw commercialError(
            'PLAN_NOT_FOUND',
            'Choose a published effective plan.',
            'NOT_FOUND',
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
          orcaDatabaseContext(actor, 'contract.create'),
        );
        const row = await tx.sellerPlanChange.create({
          data: {
            tenantId,
            contractId: contract.id,
            planVersionId: plan.id,
            requestedByUserId: actor.userId,
            effectiveOn: nextCycleDate(new Date()),
            operationKey: input.operationKey,
            status: 'REQUESTED',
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
        if (change.status === 'SCHEDULED' || change.status === 'APPLIED')
          return {
            id,
            status: change.status,
            effectiveOn: change.effectiveOn.toISOString().slice(0, 10),
          };
        if (change.status !== 'REQUESTED' || change.effectiveOn <= new Date())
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
              availableAt: change.effectiveOn,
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
    return this.prisma.withOrcaActor(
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
            closureRequestedAt: new Date(),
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
    );
  }
}
