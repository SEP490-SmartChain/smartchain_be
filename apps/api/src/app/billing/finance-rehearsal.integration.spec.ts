import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';

import {
  BankReceiptService,
  BillingClock,
  BillingFacade,
  CashWithdrawalService,
  CloseoutSettlementService,
  InvoiceQueryService,
  LedgerFacade,
  LedgerQueryService,
  MonthlyInvoiceService,
  OnDemandPayoutService,
  PayoutCommandService,
  PayoutQueryService,
  ServiceBillingOutboxService,
  WeeklyPayoutService,
} from '@orca/billing';
import { PrismaService } from '@orca/db';
import {
  AuthGuard,
  IamService,
  orcaDatabaseContext,
  type AuthPrincipal,
} from '@orca/iam';
import {
  ReportHealthService,
  ReportLogService,
  ReportQueryService,
} from '@orca/platform';
import { ApplicationError } from '@orca/shared';
import { PrivateArtifactStorage } from '@orca/uploads';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { ReportsController } from '../platform/reports.controller';
import { CashWithdrawalController } from './cash-withdrawal.controller';
import { InvoicesController } from './invoices.controller';
import { LedgerPayoutController } from './ledger-payout.controller';
import {
  REHEARSAL_ACCOUNTANT as accountant,
  REHEARSAL_DATES as dates,
  REHEARSAL_MONEY as money,
  REHEARSAL_PERIOD as period,
  seedFinanceSeller,
  seedHistoricalProceeds,
} from './finance-rehearsal.fixture';

function businessData(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || !('data' in value))
    throw new Error('Expected successful API business payload');
  return value.data;
}
import {
  FinanceRehearsalAuthController,
  REHEARSAL_SESSIONS,
} from './finance-rehearsal.preview';

const enabled = Boolean(process.env['BILLING_TEST_WORKER_URL']);
function disposableUrl(name: string): string {
  const value = process.env[name];
  if (!value || process.env['ORCA_DISPOSABLE_DB'] !== '1')
    throw new Error('SS1041 requires the disposable runner');
  const parsed = new URL(value);
  if (
    !['127.0.0.1', 'localhost'].includes(parsed.hostname) ||
    !parsed.pathname.endsWith('_test')
  )
    throw new Error('SS1041 refuses a project or non-loopback database');
  return value;
}

(enabled ? describe : describe.skip)(
  'SS-1041 screen-six financial rehearsal with real PostgreSQL RLS',
  () => {
    let owner: PrismaClient,
      appDb: PrismaService,
      worker: PrismaService,
      http: INestApplication,
      base: string;
    let instant = dates.monday;
    const clock = { now: () => instant };
    const identities = new Map<string, AuthPrincipal>();
    const previewAccounts = new Map<string, AuthPrincipal>();
    let completedScenarios = 0;
    const evidence = new Map<string, Uint8Array>();
    const artifacts = {
      putImmutable: async (key: string, bytes: Uint8Array) => {
        if (evidence.has(key))
          throw new Error('Synthetic evidence must be immutable');
        evidence.set(key, bytes);
        return createHash('sha256').update(bytes).digest('hex');
      },
      evidenceHash: async (key: string) => {
        const bytes = evidence.get(key);
        if (!bytes) throw new Error('Missing synthetic artifact');
        return createHash('sha256').update(bytes).digest('hex');
      },
    };
    let billing: BillingFacade,
      weekly: WeeklyPayoutService,
      ledger: LedgerQueryService,
      invoices: InvoiceQueryService,
      monthly: MonthlyInvoiceService,
      bank: BankReceiptService,
      reports: ReportQueryService;
    const snapshots: Record<string, unknown> = {};
    const tokenFor = (actor: AuthPrincipal): string => {
      const token = randomUUID();
      identities.set(token, actor);
      return token;
    };
    async function request(
      actor: AuthPrincipal,
      route: string,
      body?: unknown,
    ) {
      const response = await fetch(`${base}${route}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: `Bearer ${tokenFor(actor)}`,
          'content-type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const payload: unknown = await response.json();
      return { status: response.status, payload };
    }
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: disposableUrl('BILLING_TEST_OWNER_URL') } },
      });
      appDb = new PrismaService({
        datasources: { db: { url: disposableUrl('BILLING_TEST_APP_URL') } },
      });
      worker = new PrismaService({
        datasources: { db: { url: disposableUrl('BILLING_TEST_WORKER_URL') } },
      });
      for (const connection of [appDb, worker]) {
        expect(
          await connection.$queryRaw`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`,
        ).toEqual([{ rolsuper: false, rolbypassrls: false }]);
      }
      // Retire only the two known bootstrap placeholder warehouses. Their zero-version
      // IDs are test SQL identifiers, not valid directory UUIDs for the React contract.
      await owner.warehouse.updateMany({
        where: {
          id: {
            in: [
              '00000400-0000-0000-0000-000000000001',
              '00000400-0000-0000-0000-000000000002',
            ],
          },
          name: 'Test Warehouse',
        },
        data: { deletedAt: new Date() },
      });
      await owner.warehouse.create({
        data: {
          code: `SS1041-${randomUUID()}`,
          name: 'SS1041 Synthetic Hub',
          address: 'Synthetic demo only',
          provinceCode: '01',
          wardCode: 'TEST',
          latitude: 0,
          longitude: 0,
          dailyCapacity: 1000,
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
        },
      });
      billing = new BillingFacade(worker);
      weekly = new WeeklyPayoutService(worker, clock);
      ledger = new LedgerQueryService(appDb, clock);
      invoices = new InvoiceQueryService(appDb, clock);
      monthly = new MonthlyInvoiceService(worker, clock);
      reports = new ReportQueryService(appDb, clock);
      const module = await Test.createTestingModule({
        controllers: [
          LedgerPayoutController,
          CashWithdrawalController,
          InvoicesController,
          ReportsController,
          ...(process.env['SS1041_PREVIEW'] === '1'
            ? [FinanceRehearsalAuthController]
            : []),
        ],
        providers: [
          {
            provide: REHEARSAL_SESSIONS,
            useValue: {
              accounts: previewAccounts,
              tokens: identities,
              tokenFor,
            },
          },
          PayoutCommandService,
          OnDemandPayoutService,
          CashWithdrawalService,
          CloseoutSettlementService,
          BankReceiptService,
          { provide: PrismaService, useValue: appDb },
          { provide: BillingClock, useValue: clock },
          { provide: PrivateArtifactStorage, useValue: artifacts },
          {
            provide: ConfigService,
            useValue: new ConfigService({
              NODE_ENV: 'test',
              BANK_MERCHANT_REF: 'SS1041-SYNTHETIC',
            }),
          },
          { provide: LedgerQueryService, useValue: ledger },
          {
            provide: PayoutQueryService,
            useValue: new PayoutQueryService(appDb),
          },
          { provide: InvoiceQueryService, useValue: invoices },
          {
            provide: MonthlyInvoiceService,
            useValue: new MonthlyInvoiceService(appDb, clock),
          },
          { provide: ReportQueryService, useValue: reports },
          // Audit/technical/health providers are outside this finance rehearsal and never invoked.
          { provide: ReportLogService, useValue: {} },
          { provide: ReportHealthService, useValue: {} },
          {
            provide: IamService,
            useValue: {
              authenticate: async (token: string) => {
                const actor = identities.get(token);
                if (!actor)
                  throw new ApplicationError({
                    category: 'AUTHENTICATION',
                    code: 'AUTH.UNAUTHENTICATED',
                    message: 'Synthetic rehearsal session required',
                    messageKey: 'common.unauthenticated',
                    retryable: false,
                  });
                return actor;
              },
            },
          },
          I18nMessageService,
          { provide: APP_GUARD, useClass: AuthGuard },
          { provide: APP_FILTER, useClass: HttpExceptionFilter },
          { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
        ],
      }).compile();
      bank = module.get(BankReceiptService);
      http = module.createNestApplication();
      http.setGlobalPrefix('api');
      http.enableCors({ origin: 'http://127.0.0.1:2325', credentials: true });
      http.useGlobalPipes(
        new ValidationPipe({
          transform: true,
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      );
      await http.listen(0, '127.0.0.1');
      const address = http.getHttpServer().address() as AddressInfo;
      base = `http://127.0.0.1:${address.port}/api/v1`;
    });
    afterAll(async () => {
      if (process.env['SS1041_CAPTURE_ARTIFACTS'] === '1') {
        const directory = path.resolve(
          __dirname,
          '../../../../..',
          '.nx/ss1041-rehearsal',
        );
        mkdirSync(directory, { recursive: true });
        writeFileSync(
          path.join(directory, 'financial-evidence.json'),
          JSON.stringify(
            {
              task: 'SS-1041',
              synthetic: true,
              recordedAt: new Date().toISOString(),
              boundaries: [
                'historical COD/freight fixture',
                'synthetic authentication',
                'in-memory private artifact storage',
                'real HTTP controllers, validation, guards, financial services and restricted PostgreSQL RLS',
              ],
              money,
              period,
              ...snapshots,
            },
            null,
            2,
          ),
        );
      }
      if (process.env['SS1041_PREVIEW'] === '1' && completedScenarios === 2) {
        instant = dates.wednesday;
        const directory = path.resolve(
          __dirname,
          '../../../../..',
          '.nx/ss1041-rehearsal',
        );
        const runId = randomUUID();
        writeFileSync(
          path.join(directory, 'preview-ready.json'),
          JSON.stringify(
            {
              runId,
              apiUrl: `${new URL(base).origin}/api`,
              expiresAfterMinutes: 12,
              accounts: [...previewAccounts.keys()],
              syntheticOnly: true,
            },
            null,
            2,
          ),
        );
        const deadline = Date.now() + 12 * 60000;
        const stop = path.join(directory, 'preview.stop');
        while (Date.now() < deadline) {
          if (existsSync(stop) && readFileSync(stop, 'utf8').trim() === runId)
            break;
          await delay(500);
        }
      }
      await http?.close();
      await Promise.all([
        owner?.$disconnect(),
        appDb?.$disconnect(),
        worker?.$disconnect(),
      ]);
    }, 15 * 60000);
    beforeEach(() => {
      instant = dates.monday;
    });

    it('rehearses 210 - 34 - 1.3 - 2.7 = 172 million, invoices, verified receipt and one seller-requested withdrawal', async () => {
      const f = await seedFinanceSeller(owner, 'SS1041 Seller X');
      instant = new Date('2026-09-01');
      previewAccounts.set('seller-x@ss1041.example.test', f.seller);
      previewAccounts.set('staff@ss1041.example.test', f.staff);
      const credit = new LedgerFacade(worker, clock);
      await credit.credit({
        tenantId: f.tenantId,
        sourceType: 'PAYMENT_TRANSACTION',
        sourceId: f.deposit.id,
      });
      await seedHistoricalProceeds(owner, f);
      const intents = [];
      for (const type of ['RETURN_HANDLING', 'COMBO'] as const) {
        const refId = randomUUID();
        const input = {
          tenantId: f.tenantId,
          type,
          qty: '1',
          refType: 'SYNTHETIC_REHEARSAL',
          refId,
        };
        const source = await owner.outboxEvent.create({
          data: {
            tenantId: f.tenantId,
            ownerScope: 'TENANT',
            aggregateType: 'service_usage',
            aggregateId: refId,
            type: 'billing.service_requested',
            payload: {
              ...input,
              contractId: f.contract.id,
              eventAt: dates.source.toISOString(),
            },
          },
        });
        intents.push({ input, source });
      }
      const outbox = new ServiceBillingOutboxService(worker, billing);
      expect(await outbox.processOne()).toBe(true);
      expect(await outbox.processOne()).toBe(true);
      expect(await outbox.processOne()).toBe(false);
      for (const intent of intents)
        expect(
          await billing.record(intent.input, {
            sourceEventId: intent.source.id,
          }),
        ).toMatchObject({ isReplay: true });
      expect(
        await owner.sellerLedgerEntry.count({
          where: {
            tenantId: f.tenantId,
            entryType: 'FEE',
            sourceType: 'BILLABLE_EVENT',
          },
        }),
      ).toBe(3);

      instant = dates.subscription;
      const subscriptionId = await monthly.subscribe(f.tenantId);
      if (!subscriptionId)
        throw new Error('Expected current-month subscription');
      instant = new Date();
      expect(
        await invoices.paymentInstructions(f.seller, subscriptionId),
      ).toMatchObject({
        amountVnd: money.subscription,
        verificationRequired: true,
      });
      const originalPdf = await invoices.pdf(f.seller, subscriptionId);
      const receiptEvidence = await bank.uploadEvidence(
        accountant,
        f.tenantId,
        subscriptionId,
        originalPdf,
      );
      const receiptCommand = {
        operationKey: randomUUID(),
        bankReference: `SS1041-SYNTHETIC-${randomUUID()}`,
        amountVnd: money.subscription,
        evidenceKey: receiptEvidence.evidenceKey,
        receivedAt: dates.source.toISOString(),
      };
      const receipt = await bank.post(
        accountant,
        f.tenantId,
        subscriptionId,
        receiptCommand,
      );
      expect(
        await bank.post(accountant, f.tenantId, subscriptionId, receiptCommand),
      ).toEqual(receipt);
      expect(await invoices.detail(f.seller, subscriptionId)).toMatchObject({
        paymentStatus: 'PAID',
        outstandingVnd: '0',
      });
      expect(await monthly.subscribe(f.tenantId)).toBe(subscriptionId);

      instant = dates.monday;
      const beforeClose = await ledger.summary(f.seller);
      expect(beforeClose).toMatchObject({
        operatingBalanceVnd: money.net,
        depositBalanceVnd: money.deposit,
        isDebtBlocked: false,
      });
      const closed = await request(
        accountant,
        `/billing/tenants/${f.tenantId}/periods/close`,
        { month: period.month },
      );
      expect(closed).toMatchObject({ status: 201, payload: { success: true } });
      const closure = await new MonthlyInvoiceService(appDb, clock).close(
        f.tenantId,
        period.month,
        accountant,
      );
      expect(closure.invoiceIds).toHaveLength(1);
      const serviceId = closure.invoiceIds[0];
      if (!serviceId) throw new Error('Expected service invoice');
      const serviceInvoice = await invoices.detail(f.seller, serviceId);
      expect(serviceInvoice).toMatchObject({
        totalVnd: '38000000',
        documentStatus: 'ISSUED',
        paymentStatus: 'LEDGER',
        paymentRequired: false,
      });
      expect(await ledger.summary(f.seller)).toEqual(beforeClose);
      expect(
        await owner.paymentObligation.count({
          where: { tenantId: f.tenantId, invoiceId: serviceId },
        }),
      ).toBe(0);
      const invoiceLines = await invoices.lines(f.seller, serviceId, {
        limit: 100,
      });
      expect(invoiceLines.items).toHaveLength(3);
      expect(
        invoiceLines.items.every(
          (line) => line.billableEventId && line.tariffVersionRef,
        ),
      ).toBe(true);
      const pdf = await fetch(`${base}/billing/invoices/${serviceId}/pdf`, {
        headers: { authorization: `Bearer ${tokenFor(f.seller)}` },
      });
      const pdfBytes = Buffer.from(await pdf.arrayBuffer());
      expect(pdf.status).toBe(200);
      expect(pdf.headers.get('content-type')).toContain('application/pdf');
      expect(pdfBytes.subarray(0, 5).toString()).toBe('%PDF-');

      const generated = await weekly.generate(f.tenantId);
      if (!generated) throw new Error('Expected Monday statement');
      const id = generated.statementId;
      expect(await weekly.generate(f.tenantId)).toEqual({
        statementId: id,
        isReplay: true,
      });
      expect(
        await request(
          accountant,
          `/billing/statements/${id}/send?tenantId=${f.tenantId}`,
          { operationKey: randomUUID(), version: 1 },
        ),
      ).toMatchObject({
        status: 201,
        payload: { data: { status: 'SENT', version: 2 } },
      });
      expect(
        await new PayoutQueryService(appDb).detail(f.seller, id),
      ).toMatchObject({
        eligibleAmountVnd: money.net,
        closingBalanceVnd: money.net,
        transfer: null,
      });
      instant = dates.tuesday;
      const confirm = { operationKey: randomUUID(), version: 2 };
      const confirmed = await request(
        f.seller,
        `/billing/statements/${id}/confirm`,
        confirm,
      );
      expect(confirmed).toMatchObject({
        status: 201,
        payload: { data: { status: 'CONFIRMED', version: 3 } },
      });
      const confirmReplay = await request(
        f.seller,
        `/billing/statements/${id}/confirm`,
        confirm,
      );
      expect(confirmReplay.status).toBe(confirmed.status);
      expect(businessData(confirmReplay.payload)).toEqual(
        businessData(confirmed.payload),
      );
      expect(
        await request(
          accountant,
          `/billing/statements/${id}/approve?tenantId=${f.tenantId}`,
          { operationKey: randomUUID(), version: 3 },
        ),
      ).toMatchObject({
        status: 410,
      });
      instant = dates.wednesday;
      const cashPath = '/billing/cash-withdrawals';
      const bankAccount = await request(f.seller, `${cashPath}/accounts`, {
        operationKey: randomUUID(),
        bankName: 'Synthetic bank',
        accountHolder: 'Synthetic seller',
        accountNumber: '00123456',
      });
      expect(bankAccount).toMatchObject({
        status: 201,
        payload: { data: { status: 'PENDING', accountLast4: '3456' } },
      });
      const accountData = businessData(bankAccount.payload) as { id: string };
      expect(accountData).not.toHaveProperty('accountNumber');
      const withdrawalCommand = {
        operationKey: randomUUID(),
        bankAccountId: accountData.id,
        amountVnd: money.net,
      };
      expect(
        await request(f.seller, cashPath, withdrawalCommand),
      ).toMatchObject({
        status: 422,
        payload: {
          error: { code: 'COMMERCIAL.CASH_WITHDRAWAL_ACCOUNT_REQUIRED' },
        },
      });
      expect(
        await request(
          accountant,
          `${cashPath}/accounts/${accountData.id}/decision?tenantId=${f.tenantId}`,
          { decision: 'VERIFY' },
        ),
      ).toMatchObject({
        status: 201,
        payload: { data: { status: 'VERIFIED' } },
      });
      const withdrawal = await request(f.seller, cashPath, withdrawalCommand);
      expect(withdrawal).toMatchObject({
        status: 201,
        payload: { data: { status: 'REQUESTED', amountVnd: money.net } },
      });
      const withdrawalData = businessData(withdrawal.payload) as { id: string };
      const withdrawalPath = `${cashPath}/${withdrawalData.id}`;
      expect(await request(f.seller, cashPath)).toMatchObject({
        status: 200,
        payload: { data: { availableVnd: '0', heldVnd: money.net } },
      });
      expect(
        await request(
          accountant,
          `${withdrawalPath}/decision?tenantId=${f.tenantId}`,
          { decision: 'APPROVE' },
        ),
      ).toMatchObject({
        status: 201,
        payload: { data: { status: 'APPROVED' } },
      });
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId, entryType: 'PAYOUT' },
        }),
      ).toBe(0);
      const form = new FormData();
      form.set(
        'file',
        new Blob([Uint8Array.from(pdfBytes)], { type: 'application/pdf' }),
        'synthetic-transfer-proof.pdf',
      );
      const upload = await fetch(
        `${base}${withdrawalPath}/evidence?tenantId=${f.tenantId}`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${tokenFor(accountant)}` },
          body: form,
        },
      );
      expect(upload.status).toBe(201);
      const uploaded = businessData(await upload.json()) as {
        evidenceKey: string;
      };
      const pay = {
        bankReference: `SS1041-SIMULATED-TRANSFER-${randomUUID()}`,
        evidenceKey: uploaded.evidenceKey,
        transferredAt: dates.wednesday.toISOString(),
      };
      const paid = await request(
        accountant,
        `${withdrawalPath}/transfer?tenantId=${f.tenantId}`,
        pay,
      );
      expect(paid).toMatchObject({
        status: 201,
        payload: { data: { status: 'PAID', amountVnd: money.net } },
      });
      const payReplay = await request(
        accountant,
        `${withdrawalPath}/transfer?tenantId=${f.tenantId}`,
        pay,
      );
      expect(payReplay.status).toBe(paid.status);
      expect(businessData(payReplay.payload)).toEqual(
        businessData(paid.payload),
      );
      expect(
        await owner.payoutTransfer.count({
          where: { tenantId: f.tenantId, status: 'CONFIRMED' },
        }),
      ).toBe(0);
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: f.tenantId, entryType: 'PAYOUT' },
        }),
      ).toBe(1);
      expect(await ledger.summary(f.seller)).toMatchObject({
        operatingBalanceVnd: '0',
        depositBalanceVnd: money.deposit,
        debtVnd: '0',
      });
      const dashboard = await reports.view(
        'seller',
        orcaDatabaseContext(f.seller, 'report_seller.read'),
        { from: period.from, to: period.to },
      );
      expect(
        dashboard.sections.find((section) => section.id === 'fees')?.metrics,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: 'serviceFees',
            value: '38000000',
            basis: 'immutable_billable_event_accrual_not_cash_revenue',
          }),
        ]),
      );
      const httpDashboard = await request(
        f.seller,
        `/reports/seller?from=${period.from}&to=${period.to}`,
      );
      expect(httpDashboard.status).toBe(200);
      expect(businessData(httpDashboard.payload)).toEqual(dashboard);
      expect(await request(f.seller, '/reports/options')).toMatchObject({
        status: 200,
        payload: { data: { views: ['seller', 'inventory'] } },
      });
      const detail = await new PayoutQueryService(appDb).detail(f.seller, id);
      expect(JSON.stringify(paid.payload)).not.toContain(pay.evidenceKey);
      snapshots['sellerX'] = {
        tenantId: f.tenantId,
        statement: detail,
        withdrawal: businessData(paid.payload),
        ledgerBefore: beforeClose,
        ledgerAfter: await ledger.summary(f.seller),
        serviceInvoice,
        invoiceLines,
        dashboard,
        subscription: await invoices.detail(f.seller, subscriptionId),
        milestones: ['DRAFT', 'SENT', 'CONFIRMED', 'APPROVED', 'PAID'],
      };
      if (process.env['SS1041_CAPTURE_ARTIFACTS'] === '1') {
        mkdirSync(
          path.resolve(__dirname, '../../../../..', '.nx/ss1041-rehearsal'),
          { recursive: true },
        );
        writeFileSync(
          path.resolve(
            __dirname,
            '../../../../..',
            '.nx/ss1041-rehearsal/service-invoice.pdf',
          ),
          pdfBytes,
        );
      }
      await expect(
        appDb.withOrcaActor(
          orcaDatabaseContext(accountant, 'finance.create', {
            tenantId: f.tenantId,
          }),
          (tx) =>
            tx.invoice.update({
              where: { id: serviceId },
              data: { totalVnd: '1' },
            }),
        ),
      ).rejects.toThrow();
      expect(await invoices.detail(f.seller, serviceId)).toEqual(
        serviceInvoice,
      );
      completedScenarios += 1;
    }, 120000);

    it('shows wholesale debt within its actual contract limit and keeps seller financial boundaries', async () => {
      const f = await seedFinanceSeller(
        owner,
        'SS1041 Wholesale Seller',
        '20000000',
      );
      previewAccounts.set('wholesale@ss1041.example.test', f.seller);
      const now = new Date();
      // Historical outstanding fee; no fake payment or direct balance rewrite.
      await owner.sellerLedgerEntry.create({
        data: {
          tenantId: f.tenantId,
          accountKind: 'OPERATING',
          entryType: 'FEE',
          signedAmountVnd: '-12000000',
          sourceType: 'SYNTHETIC_HISTORICAL_FEE',
          sourceId: randomUUID(),
          componentKey: 'WHOLESALE',
          effectiveAt: now,
          postedAt: now,
          evidenceRef: 'SS1044 synthetic current-period debt',
        },
      });
      instant = now;
      const summary = await ledger.summary(f.seller);
      expect(summary).toMatchObject({
        operatingBalanceVnd: '-12000000',
        debtVnd: '12000000',
        creditLimitVnd: '20000000',
        isOverLimit: false,
        isOverdue: false,
        isDebtBlocked: false,
      });
      const allowed = await appDb.withOrcaActor(
        orcaDatabaseContext(f.seller, 'orders.create'),
        (tx) =>
          tx.$queryRaw<
            { allowed: boolean }[]
          >`SELECT orca_order_debt_allowed(${f.tenantId}::uuid) AS allowed`,
      );
      expect(allowed[0]?.allowed).toBe(true);
      instant = dates.monday;
      const debtStatement = await weekly.generate(f.tenantId);
      if (!debtStatement) throw new Error('Expected debt statement');
      expect(
        await new PayoutQueryService(appDb).detail(
          f.seller,
          debtStatement.statementId,
        ),
      ).toMatchObject({ eligibleAmountVnd: '0' });
      instant = now;
      expect(
        await owner.payoutTransfer.count({ where: { tenantId: f.tenantId } }),
      ).toBe(0);
      expect(await request(f.staff, '/billing/ledger/summary')).toMatchObject({
        status: 403,
      });
      const staffReport = await reports.view(
        'seller',
        orcaDatabaseContext(f.staff, 'report_seller.read'),
        { from: period.from, to: period.to },
      );
      expect(
        staffReport.sections.some((section) => section.id === 'fees'),
      ).toBe(false);
      const foreign = await seedFinanceSeller(owner, 'SS1041 Foreign Seller');
      expect(
        await request(
          foreign.seller,
          `/billing/ledger/summary?tenantId=${f.tenantId}`,
        ),
      ).toMatchObject({ status: 403 });
      expect(
        await request(
          foreign.seller,
          `/billing/invoices/${(await owner.invoice.findFirstOrThrow({ where: { tenantId: { not: foreign.tenantId } } })).id}`,
        ),
      ).toMatchObject({ status: 404 });
      const boundary = await seedFinanceSeller(
        owner,
        'SS1044 Credit Boundary',
        '20000000',
      );
      await owner.sellerLedgerEntry.create({
        data: {
          tenantId: boundary.tenantId,
          accountKind: 'OPERATING',
          entryType: 'FEE',
          signedAmountVnd: '-20000000',
          sourceType: 'SYNTHETIC_HISTORICAL_FEE',
          sourceId: randomUUID(),
          componentKey: 'EXACT_LIMIT',
          effectiveAt: now,
          postedAt: now,
          evidenceRef: 'SS1044 exact-limit boundary',
        },
      });
      expect((await ledger.summary(boundary.seller)).isDebtBlocked).toBe(false);
      const exact = await appDb.withOrcaActor(
        orcaDatabaseContext(boundary.seller, 'orders.create'),
        (tx) =>
          tx.$queryRaw<
            { allowed: boolean }[]
          >`SELECT orca_order_debt_allowed(${boundary.tenantId}::uuid) AS allowed`,
      );
      expect(exact[0]?.allowed).toBe(true);
      await owner.sellerLedgerEntry.create({
        data: {
          tenantId: boundary.tenantId,
          accountKind: 'OPERATING',
          entryType: 'FEE',
          signedAmountVnd: '-1',
          sourceType: 'SYNTHETIC_HISTORICAL_FEE',
          sourceId: randomUUID(),
          componentKey: 'EXCESS_ONE_VND',
          effectiveAt: now,
          postedAt: now,
          evidenceRef: 'SS1044 one VND above limit',
        },
      });
      expect((await ledger.summary(boundary.seller)).isDebtBlocked).toBe(true);
      const blocked = await appDb.withOrcaActor(
        orcaDatabaseContext(boundary.seller, 'orders.create'),
        (tx) =>
          tx.$queryRaw<
            { allowed: boolean }[]
          >`SELECT orca_order_debt_allowed(${boundary.tenantId}::uuid) AS allowed`,
      );
      expect(blocked[0]?.allowed).toBe(false);
      snapshots['wholesale'] = {
        withinLimit: summary,
        canAcceptNewOrderByDebtGate: allowed[0]?.allowed,
        overLimit: await ledger.summary(boundary.seller),
        exactLimitAccepts: exact[0]?.allowed,
        blockedAfterExcess: blocked[0]?.allowed === false,
      };
      completedScenarios += 1;
    }, 60000);
  },
);
