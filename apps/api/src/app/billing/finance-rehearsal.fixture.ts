import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

import type { AuthPrincipal } from '@orca/iam';

// Keep all real posting timestamps before the next month-end Monday cutoff.
const observedAt = new Date();
const month = new Date(observedAt.getTime() + 7 * 3600000)
  .toISOString()
  .slice(0, 7);
const first = new Date(`${month}-01T00:00:00Z`);
const next = new Date(first);
next.setUTCMonth(next.getUTCMonth() + 1);
const last = new Date(next.getTime() - 86400000);
const monday = new Date(next);
while (monday.getUTCDay() !== 1) monday.setUTCDate(monday.getUTCDate() + 1);
const cutoff = new Date(`${monday.toISOString().slice(0, 10)}T06:00:00+07:00`);
export const REHEARSAL_PERIOD = {
  month,
  from: `${month}-01`,
  to: last.toISOString().slice(0, 10),
};
export const REHEARSAL_DATES = {
  source: new Date(
    Math.max(
      new Date(`${month}-01T00:00:00+07:00`).getTime(),
      observedAt.getTime() - 1000,
    ),
  ),
  subscription: new Date(`${month}-01T00:00:00+07:00`),
  monday: cutoff,
  tuesday: new Date(cutoff.getTime() + 27 * 3600000),
  wednesday: new Date(cutoff.getTime() + 51 * 3600000),
};
export const REHEARSAL_MONEY = {
  cod: '210000000',
  freight: '34000000',
  returns: '1300000',
  services: '2700000',
  net: '172000000',
  deposit: '3000000',
  subscription: '500000',
} as const;
export const REHEARSAL_ACCOUNTANT: AuthPrincipal = {
  actorScope: 'PLATFORM',
  tenantId: null,
  userId: '00000300-0000-0000-0000-000000000005',
  sessionId: randomUUID(),
  roles: ['ORCA_ACCOUNTANT'],
  permissions: [],
  email: 'accountant@example.test',
  fullName: 'Synthetic rehearsal Accountant',
  phone: null,
  avatarUrl: null,
};

/** Historical input only, on the runner-owned disposable DB. Never disables a trigger. */
export async function seedFinanceSeller(
  db: PrismaClient,
  name: string,
  creditLimitVnd = '5000000',
  claimCapVnd = '1000000',
  qaOptions: {
    standard?: boolean;
    effectiveTo?: Date;
    acceptedAt?: Date;
    unconfirmedCustom?: boolean;
  } = {},
) {
  const tenantId = randomUUID();
  await db.tenant.create({ data: { id: tenantId, name, slug: tenantId } });
  const actors: AuthPrincipal[] = [];
  for (const roleCode of ['SELLER_OWNER', 'SELLER_STAFF'] as const) {
    const userId = randomUUID();
    await db.user.create({
      data: {
        id: userId,
        tenantId,
        email: `${userId}@example.test`,
        fullName: `${name} ${roleCode}`,
        passwordHash: 'synthetic-no-login',
        emailVerifiedAt: new Date('2026-09-01'),
      },
    });
    const role = await db.role.findUniqueOrThrow({ where: { code: roleCode } });
    await db.userRole.create({ data: { tenantId, userId, roleId: role.id } });
    actors.push({
      ...REHEARSAL_ACCOUNTANT,
      actorScope: 'TENANT',
      tenantId,
      userId,
      roles: [roleCode],
      email: `${userId}@example.test`,
      fullName: name,
    });
  }
  const seller = actors[0],
    staff = actors[1];
  if (!seller || !staff) throw new Error('Synthetic seller roles missing');
  const plan = await db.subscriptionPlan.create({
    data: {
      code: tenantId,
      name: 'SS1041 synthetic plan',
      orderQuota: 0,
      apiCallQuota: 0,
    },
  });
  const version = await db.servicePlanVersion.create({
    data: {
      planId: plan.id,
      versionNo: 1,
      monthlyFeeVnd: REHEARSAL_MONEY.subscription,
      salesOrderAllowance: 0,
      storageAllowanceM3: '0',
      warehouseAllowance: 3,
      includedServices: { inboundCartonAllowance: '0' },
      effectiveFrom: new Date('2026-01-01'),
      publishedByPlatformUserId: '00000300-0000-0000-0000-000000000001',
    },
  });
  const tariff = await db.serviceTariffVersion.create({
    data: {
      code: tenantId,
      versionNo: 1,
      effectiveFrom: new Date('2026-01-01'),
      status: 'DRAFT',
      publishedByPlatformUserId: '00000300-0000-0000-0000-000000000001',
    },
  });
  await db.serviceTariffLine.createMany({
    data: [
      {
        feeType: 'RETURN_HANDLING',
        unit: 'PARCEL',
        unitPriceVnd: REHEARSAL_MONEY.returns,
      },
      {
        feeType: 'COMBO',
        unit: 'COMBO',
        unitPriceVnd: REHEARSAL_MONEY.services,
      },
    ].map((line) => ({
      ...line,
      tariffVersionId: tariff.id,
      lowerBound: '0',
      roundingPolicy: { version: 1, rounding: 'CEIL_VND' },
    })),
  });
  await db.serviceTariffVersion.update({
    where: { id: tariff.id },
    data: { status: 'PUBLISHED' },
  });
  const freight = await db.sellerFreightTariffVersion.create({
    data: {
      code: tenantId,
      versionNo: 1,
      effectiveFrom: new Date('2026-01-01'),
      status: 'PUBLISHED',
      referenceBasis: { synthetic: true },
    },
  });
  const contract = await db.sellerContract.create({
    data: {
      tenantId,
      contractKind: qaOptions.standard ? 'STANDARD' : 'CUSTOM',
      agreementVersionRef: 'SS1041-SYNTHETIC-HISTORY',
      planVersionId: version.id,
      serviceTariffVersionId: tariff.id,
      freightTariffVersionId: freight.id,
      status: qaOptions.unconfirmedCustom
        ? 'DRAFT'
        : qaOptions.standard
          ? 'ACCEPTED'
          : 'CONFIRMED',
      acceptedByUserId: qaOptions.standard ? seller.userId : undefined,
      acceptedAt: qaOptions.standard
        ? (qaOptions.acceptedAt ?? new Date('2026-09-01'))
        : undefined,
      confirmedByPlatformUserId:
        qaOptions.standard || qaOptions.unconfirmedCustom
          ? undefined
          : '00000300-0000-0000-0000-000000000001',
      confirmedAt:
        qaOptions.standard || qaOptions.unconfirmedCustom
          ? undefined
          : new Date('2026-09-01'),
      effectiveTo: qaOptions.effectiveTo,
      signedEvidenceKey: 'synthetic-contract-no-real-signature',
      effectiveFrom: new Date('2026-09-01'),
      depositRequiredVnd: REHEARSAL_MONEY.deposit,
      creditLimitVnd,
      claimCapVnd,
    },
  });
  const obligation = await db.paymentObligation.create({
    data: {
      tenantId,
      contractId: contract.id,
      purpose: 'DEPOSIT',
      periodKey: 'INITIAL',
      amountDueVnd: REHEARSAL_MONEY.deposit,
      dueOn: new Date('2026-09-08'),
      status: 'SATISFIED',
      sourceReference: `SS1041:INITIAL:${tenantId}`,
    },
  });
  const initialPlan = await db.paymentObligation.create({
    data: {
      tenantId,
      contractId: contract.id,
      purpose: 'PLAN_FEE',
      periodKey: 'INITIAL',
      amountDueVnd: REHEARSAL_MONEY.subscription,
      dueOn: new Date('2026-09-08'),
      status: 'SATISFIED',
      sourceReference: `SS1041:INITIAL-PLAN:${tenantId}`,
    },
  });
  const deposit = await db.paymentTransaction.create({
    data: {
      tenantId,
      provider: 'BANK',
      environment: 'SANDBOX',
      merchantRef: 'SS1041-SYNTHETIC',
      internalReference: randomUUID(),
      amountVnd: '3500000',
      currency: 'VND',
      status: 'VERIFIED',
      verifiedAt: new Date('2026-09-01'),
      verifiedByPlatformUserId: REHEARSAL_ACCOUNTANT.userId,
      bankReference: randomUUID(),
      evidenceKey: 'synthetic-historical-deposit-not-real-bank-evidence',
    },
  });
  await db.paymentAllocation.create({
    data: {
      tenantId,
      paymentTransactionId: deposit.id,
      paymentObligationId: obligation.id,
      amountVnd: REHEARSAL_MONEY.deposit,
      allocationReference: randomUUID(),
    },
  });
  await db.paymentAllocation.create({
    data: {
      tenantId,
      paymentTransactionId: deposit.id,
      paymentObligationId: initialPlan.id,
      amountVnd: REHEARSAL_MONEY.subscription,
      allocationReference: randomUUID(),
    },
  });
  await db.tenant.update({
    where: { id: tenantId },
    data: {
      currentContractId: contract.id,
      serviceStatus:
        qaOptions.effectiveTo || qaOptions.unconfirmedCustom
          ? 'SUSPENDED'
          : 'ACTIVE',
      serviceActivatedAt: new Date('2026-09-01'),
    },
  });
  return { tenantId, seller, staff, contract, tariff, freight, deposit };
}

/** Carrier import is historical synthetic evidence, not a test of live remittance verification. */
export async function seedHistoricalProceeds(
  db: PrismaClient,
  fixture: Awaited<ReturnType<typeof seedFinanceSeller>>,
) {
  const { tenantId, freight, contract } = fixture;
  const fee = await db.billableEvent.create({
    data: {
      tenantId,
      feeType: 'FREIGHT',
      refType: 'SYNTHETIC_HISTORICAL_PARCEL',
      refId: randomUUID(),
      componentKey: 'SS1041-HISTORY',
      eventAt: REHEARSAL_DATES.source,
      tariffVersionRef: freight.id,
      freightTariffVersionId: freight.id,
      quantity: '1',
      unit: 'PARCEL',
      unitPriceVnd: REHEARSAL_MONEY.freight,
      amountVnd: REHEARSAL_MONEY.freight,
      calculationSnapshot: {
        schemaVersion: 1,
        contractId: contract.id,
        syntheticHistoricalImport: true,
        source: 'SS1042 sample; not a live carrier result',
      },
    },
  });
  await db.sellerLedgerEntry.createMany({
    data: [
      {
        tenantId,
        accountKind: 'OPERATING',
        entryType: 'FEE',
        signedAmountVnd: `-${REHEARSAL_MONEY.subscription}`,
        sourceType: 'SYNTHETIC_INITIAL_PLAN',
        sourceId: randomUUID(),
        componentKey: 'INITIAL',
        evidenceRef:
          'SS1042 historical funded initial plan; not current service fees',
        effectiveAt: new Date('2026-09-01'),
        postedAt: new Date('2026-09-01'),
      },

      {
        tenantId,
        accountKind: 'OPERATING',
        entryType: 'COD_CREDIT',
        signedAmountVnd: REHEARSAL_MONEY.cod,
        sourceType: 'SYNTHETIC_HISTORICAL_COD',
        sourceId: randomUUID(),
        componentKey: 'COD',
        evidenceRef: 'SS1042 synthetic historical COD; not a real remittance',
        effectiveAt: REHEARSAL_DATES.source,
        postedAt: REHEARSAL_DATES.source,
      },
      {
        tenantId,
        accountKind: 'OPERATING',
        entryType: 'FEE',
        signedAmountVnd: `-${REHEARSAL_MONEY.freight}`,
        sourceType: 'BILLABLE_EVENT',
        sourceId: fee.id,
        componentKey: 'HISTORICAL_FREIGHT',
        evidenceRef: 'SS1042 synthetic historical seller freight',
        effectiveAt: REHEARSAL_DATES.source,
        postedAt: REHEARSAL_DATES.source,
      },
    ],
  });
}
