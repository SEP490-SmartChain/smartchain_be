import { randomUUID } from 'node:crypto';

import { Prisma, type Prisma as PrismaTypes } from '@prisma/client';

/** Caller owns the seller lock and finance context; SQL rechecks verified funding before the state transition. */
export async function activateFundedSeller(
  tx: PrismaTypes.TransactionClient,
  tenantId: string,
  now: Date,
): Promise<boolean> {
  const tenant = await tx.tenant.findUnique({
    where: { id: tenantId },
    select: {
      status: true,
      serviceStatus: true,
      currentContractId: true,
      deletedAt: true,
    },
  });
  if (
    !tenant ||
    tenant.status !== 'ACTIVE' ||
    tenant.deletedAt ||
    tenant.serviceStatus !== 'PENDING_ACTIVATION' ||
    !tenant.currentContractId
  )
    return false;
  if (!(await currentContractFunded(tx, tenantId, now))) return false;
  await tx.tenant.update({
    where: { id: tenantId },
    data: {
      serviceStatus: 'ACTIVE',
      serviceActivatedAt: now,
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
        aggregateId: tenant.currentContractId,
        type: 'commercial.service_activated',
        payload: {
          version: '1.0',
          tenantId,
          contractId: tenant.currentContractId,
          activatedAt: now.toISOString(),
        },
      },
    ],
  });
  return true;
}

/** Read-only funding check; the caller keeps the seller lock through the state transition. */
export async function currentContractFunded(
  tx: PrismaTypes.TransactionClient,
  tenantId: string,
  now: Date,
): Promise<boolean> {
  const tenant = await tx.tenant.findUnique({
    where: { id: tenantId },
    select: { status: true, deletedAt: true, currentContractId: true },
  });
  if (
    !tenant ||
    tenant.status !== 'ACTIVE' ||
    tenant.deletedAt ||
    !tenant.currentContractId
  )
    return false;
  const contract = await tx.sellerContract.findFirst({
    where: {
      id: tenant.currentContractId,
      tenantId,
      status: { in: ['ACCEPTED', 'CONFIRMED'] },
      effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
    },
  });
  if (!contract) return false;
  const owners = await tx.user.findMany({
    where: {
      tenantId,
      status: 'ACTIVE',
      deletedAt: null,
      emailVerifiedAt: { not: null },
      roles: { some: { role: { code: 'SELLER_OWNER', deletedAt: null } } },
    },
    select: {
      id: true,
      roles: { select: { role: { select: { code: true, deletedAt: true } } } },
    },
  });
  if (
    !owners.some((owner) =>
      owner.roles
        .filter((grant) => !grant.role.deletedAt)
        .every(
          (grant) =>
            grant.role.code === 'SELLER_OWNER' ||
            grant.role.code === 'SELLER_STAFF',
        ),
    )
  )
    return false;
  const plan = await tx.servicePlanVersion.findUnique({
    where: { id: contract.planVersionId },
    select: { monthlyFeeVnd: true },
  });
  if (!plan) return false;
  const obligations = await tx.paymentObligation.findMany({
    where: {
      tenantId,
      contractId: contract.id,
      periodKey: `INITIAL:${contract.id}`,
      purpose: { in: ['PLAN_FEE', 'DEPOSIT'] },
    },
    include: {
      orcaPaymentAllocationPaymentObligationId: {
        include: { orcaPaymentTransaction: { select: { status: true } } },
      },
    },
  });
  for (const component of [
    { purpose: 'PLAN_FEE', required: plan.monthlyFeeVnd },
    { purpose: 'DEPOSIT', required: contract.depositRequiredVnd },
  ]) {
    const paid = obligations
      .filter((obligation) => obligation.purpose === component.purpose)
      .flatMap(
        (obligation) => obligation.orcaPaymentAllocationPaymentObligationId,
      )
      .filter(
        (allocation) => allocation.orcaPaymentTransaction.status === 'VERIFIED',
      )
      .reduce(
        (sum, allocation) => sum.plus(allocation.amountVnd),
        new Prisma.Decimal(0),
      );
    if (paid.lessThan(component.required)) return false;
  }
  return true;
}
