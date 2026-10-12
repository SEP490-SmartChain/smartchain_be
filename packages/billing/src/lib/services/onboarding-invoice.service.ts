import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '@smartchain/db';
import { orcaDatabaseContext, type AuthPrincipal } from '@smartchain/iam';

import { commercialError } from '../domain/commercial.errors';
import { allocationState, dueOn } from '../domain/commercial.rules';

export interface InvoiceView {
  readonly id: string;
  readonly contractId: string;
  readonly invoiceNo: string;
  readonly documentType: string;
  readonly documentStatus: string;
  readonly paymentStatus: 'UNPAID' | 'PARTIAL' | 'PAID' | 'EXPIRED';
  readonly totalVnd: string;
  readonly paidVnd: string;
  readonly dueOn: string;
  readonly obligations: readonly {
    id: string;
    purpose: string;
    amountDueVnd: string;
    paidVnd: string;
    status: string;
  }[];
}

@Injectable()
export class OnboardingInvoiceService {
  constructor(private readonly prisma: PrismaService) {}

  async sellers(
    actor: AuthPrincipal,
    search?: string,
  ): Promise<{ sellers: { id: string; name: string }[] }> {
    if (
      actor.actorScope !== 'PLATFORM' ||
      !actor.roles.some(
        (role) => role === 'ORCA_ADMIN' || role === 'ORCA_ACCOUNTANT',
      )
    )
      throw commercialError(
        'FINANCE_PLATFORM_REQUIRED',
        'Only platform finance actors may browse seller invoice resources.',
        'AUTHORIZATION',
      );
    return this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read'),
      async (tx) => ({
        sellers: await tx.tenant.findMany({
          where: {
            deletedAt: null,
            ...(search?.trim()
              ? {
                  name: {
                    contains: search.trim(),
                    mode: 'insensitive' as const,
                  },
                }
              : {}),
          },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
          take: 100,
        }),
      }),
    );
  }

  async issueForVerifiedContract(
    tenantId: string,
    contractId: string,
  ): Promise<string> {
    return this.prisma.withSystemJobContext(
      'commercial_invoice',
      'finance.create',
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM tenants WHERE id=${tenantId}::uuid FOR UPDATE`;
        const contract = await tx.sellerContract.findFirst({
          where: {
            id: contractId,
            tenantId,
            status: { in: ['ACCEPTED', 'CONFIRMED'] },
          },
        });
        if (!contract)
          throw commercialError(
            'CONTRACT_NOT_ACCEPTED',
            'Invoice issuance requires the verified current agreement.',
            'BUSINESS_RULE',
          );
        const tenant = await tx.tenant.findUnique({
          where: { id: tenantId },
          select: { currentContractId: true },
        });
        if (tenant?.currentContractId !== contract.id)
          throw commercialError(
            'CONTRACT_NOT_CURRENT',
            'This invoice intent is no longer the current agreement.',
          );
        const periodKey = `INITIAL:${contract.id}`;
        const existing = await tx.invoice.findFirst({
          where: {
            tenantId,
            contractId,
            documentType: 'ONBOARDING',
            periodKey,
          },
        });
        if (existing) return existing.id;
        const plan = await tx.servicePlanVersion.findUnique({
          where: { id: contract.planVersionId },
        });
        if (!plan)
          throw commercialError(
            'PLAN_NOT_FOUND',
            'The frozen plan version is unavailable.',
            'NOT_FOUND',
          );
        const issuedAt = new Date();
        const invoiceId = randomUUID();
        const deadline = dueOn(issuedAt);
        await tx.invoice.create({
          data: {
            id: invoiceId,
            tenantId,
            contractId,
            invoiceNo: `ONB-${invoiceId}`,
            documentType: 'ONBOARDING',
            periodKey,
            status: 'DRAFT',
            dueOn: deadline,
            totalVnd: plan.monthlyFeeVnd.plus(contract.depositRequiredVnd),
          },
        });
        const purposes = [
          {
            purpose: 'PLAN_FEE' as const,
            amount: plan.monthlyFeeVnd,
            account: 'OPERATING' as const,
          },
          {
            purpose: 'DEPOSIT' as const,
            amount: contract.depositRequiredVnd,
            account: 'DEPOSIT' as const,
          },
        ];
        let lineNo = 0;
        for (const component of purposes) {
          lineNo += 1;
          await tx.invoiceLine.create({
            data: {
              tenantId,
              invoiceId,
              lineNo,
              descriptionSnapshot: component.purpose,
              quantity: new Prisma.Decimal(1),
              unit: component.purpose === 'PLAN_FEE' ? 'MONTH' : 'DEPOSIT',
              unitPriceVnd: component.amount,
              amountVnd: component.amount,
              obligationPurpose: component.purpose,
            },
          });
          if (component.amount.greaterThan(0)) {
            await tx.paymentObligation.create({
              data: {
                tenantId,
                contractId,
                invoiceId,
                purpose: component.purpose,
                periodKey,
                amountDueVnd: component.amount,
                dueOn: deadline,
                status: 'OPEN',
                sourceReference: `ONBOARDING:${contract.id}:${component.purpose}`,
              },
            });
          }
        }
        if (plan.monthlyFeeVnd.greaterThan(0)) {
          await tx.sellerLedgerEntry.create({
            data: {
              tenantId,
              accountKind: 'OPERATING',
              entryType: 'FEE',
              signedAmountVnd: plan.monthlyFeeVnd.negated(),
              sourceType: 'ONBOARDING_PLAN_FEE',
              sourceId: contract.id,
              componentKey: 'INITIAL',
              effectiveAt: issuedAt,
              postedAt: issuedAt,
              evidenceRef: invoiceId,
            },
          });
        }
        await tx.invoice.update({
          where: { id: invoiceId },
          data: { status: 'ISSUED', issuedAt },
        });
        return invoiceId;
      },
      { tenantId, jobId: contractId },
    );
  }

  async list(
    actor: AuthPrincipal,
    targetTenantId?: string,
  ): Promise<{ invoices: InvoiceView[] }> {
    const tenantId = actor.tenantId ?? targetTenantId;
    if (!tenantId)
      throw commercialError(
        'SELLER_TARGET_REQUIRED',
        'Choose an authorized seller resource.',
        'VALIDATION',
      );
    return this.prisma.withOrcaActor(
      orcaDatabaseContext(actor, 'finance.read', { tenantId }),
      async (tx) => {
        const rows = await tx.invoice.findMany({
          where: { tenantId },
          orderBy: { createdAt: 'desc' },
          take: 50,
          include: {
            orcaPaymentObligationInvoiceId: {
              include: {
                orcaPaymentAllocationPaymentObligationId: {
                  include: {
                    orcaPaymentTransaction: { select: { status: true } },
                  },
                },
              },
            },
          },
        });
        return {
          invoices: rows.map((row) => {
            let paid = new Prisma.Decimal(0);
            const obligations = row.orcaPaymentObligationInvoiceId.map(
              (obligation) => {
                const amount =
                  obligation.orcaPaymentAllocationPaymentObligationId
                    .filter(
                      (allocation) =>
                        allocation.orcaPaymentTransaction.status === 'VERIFIED',
                    )
                    .reduce(
                      (sum, allocation) => sum.plus(allocation.amountVnd),
                      new Prisma.Decimal(0),
                    );
                paid = paid.plus(amount);
                return {
                  id: obligation.id,
                  purpose: obligation.purpose,
                  amountDueVnd: obligation.amountDueVnd.toFixed(0),
                  paidVnd: amount.toFixed(0),
                  status: allocationState(
                    obligation.amountDueVnd,
                    amount,
                    obligation.dueOn,
                    new Date(),
                  ),
                };
              },
            );
            return {
              id: row.id,
              contractId: row.contractId,
              invoiceNo: row.invoiceNo,
              documentType: row.documentType,
              documentStatus: row.status,
              paymentStatus: allocationState(
                row.totalVnd,
                paid,
                row.dueOn,
                new Date(),
              ),
              totalVnd: row.totalVnd.toFixed(0),
              paidVnd: paid.toFixed(0),
              dueOn: row.dueOn.toISOString().slice(0, 10),
              obligations,
            };
          }),
        };
      },
    );
  }
}
