import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

import {
  CashWithdrawalService,
  LedgerQueryService,
  CloseoutSettlementService,
  PayoutQueryService,
  PayoutCommandService,
  OnDemandPayoutService,
} from '@orca/billing';
import {
  AuthGuard,
  IamService,
  type AuthPrincipal,
  type AuthRole,
} from '@orca/iam';
import { ApplicationError } from '@orca/shared';

import { LedgerPayoutController } from './ledger-payout.controller';
import { CashWithdrawalController } from './cash-withdrawal.controller';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';

const id = '10120001-0000-4000-8000-000000000001';
const other = '10120001-0000-4000-8000-000000000002';
function actor(role: AuthRole): AuthPrincipal {
  const isSeller = role.startsWith('SELLER_');
  return {
    userId: id,
    sessionId: id,
    actorScope: isSeller ? 'TENANT' : 'PLATFORM',
    tenantId: isSeller ? id : null,
    roles: [role],
    permissions: [],
    email: 'synthetic@example.test',
    fullName: 'Synthetic',
    phone: null,
    avatarUrl: null,
  };
}
describe('LedgerPayoutController HTTP contract', () => {
  let app: INestApplication, base: string;
  const iam = { authenticate: jest.fn() };
  const withdrawals = {
    request: jest.fn(),
    decide: jest.fn(),
    record: jest.fn(),
  };
  const ledger = { summary: jest.fn(), entries: jest.fn() };
  const payouts = { list: jest.fn(), detail: jest.fn(), lines: jest.fn() };
  const closeout = {
    summary: jest.fn(),
    uploadEvidence: jest.fn(),
    offset: jest.fn(),
    refund: jest.fn(),
  };
  const commands = {
    send: jest.fn(),
    confirm: jest.fn(),
    dispute: jest.fn(),
    resolve: jest.fn(),
    approve: jest.fn(),
    uploadEvidence: jest.fn(),
    pay: jest.fn(),
  };
  const headers = {
    authorization: 'Bearer synthetic-token',
    'content-type': 'application/json',
  };
  const post = (
    path: string,
    payload: unknown = { operationKey: id, version: 1 },
  ) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [LedgerPayoutController, CashWithdrawalController],
      providers: [
        { provide: CashWithdrawalService, useValue: withdrawals },
        { provide: IamService, useValue: iam },
        { provide: LedgerQueryService, useValue: ledger },
        { provide: PayoutQueryService, useValue: payouts },
        { provide: PayoutCommandService, useValue: commands },
        { provide: CloseoutSettlementService, useValue: closeout },
        { provide: OnDemandPayoutService, useValue: {} },
        I18nMessageService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    // Nest's HTTP adapter exposes the actual loopback listener address here.
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/billing`;
  });
  afterAll(async () => app?.close());
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(actor('SELLER_OWNER'));
    payouts.list.mockResolvedValue({
      items: [],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
    commands.confirm.mockResolvedValue({
      statementId: id,
      status: 'CONFIRMED',
      version: 2,
    });
  });

  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
  ] as AuthRole[])('denies closeout mutation by %s', async (role) => {
    iam.authenticate.mockResolvedValue(actor(role));
    for (const action of ['offsets', 'refunds'])
      expect(
        (
          await post('/closeout/' + action + '?tenantId=' + id, {
            operationKey: id,
            contractId: id,
            expectedVersion: 1,
            amountVnd: '100',
            reason: 'Synthetic approved offset',
            evidenceKey: 'synthetic',
          })
        ).status,
      ).toBe(403);
    expect(closeout.offset).not.toHaveBeenCalled();
    expect(closeout.refund).not.toHaveBeenCalled();
  });
  it('validates exact closeout money and explicit transfer timezone before calling the service', async () => {
    iam.authenticate.mockResolvedValue(actor('ORCA_ACCOUNTANT'));
    const payload = {
      operationKey: id,
      contractId: id,
      expectedVersion: 1,
      amountVnd: '1.5',
      reason: 'Synthetic evidence',
      evidenceKey: 'synthetic',
    };
    expect(
      (await post('/closeout/offsets?tenantId=' + id, payload)).status,
    ).toBe(400);
    expect(
      (
        await post('/closeout/refunds?tenantId=' + id, {
          ...payload,
          amountVnd: '100',
          bankReference: 'synthetic',
          transferredAt: '2026-11-05T02:00:00',
        })
      ).status,
    ).toBe(400);
    expect(closeout.offset).not.toHaveBeenCalled();
    expect(closeout.refund).not.toHaveBeenCalled();
  });
  it('returns the standard envelope for Accountant closeout settlement', async () => {
    iam.authenticate.mockResolvedValue(actor('ORCA_ACCOUNTANT'));
    closeout.offset.mockResolvedValue({
      contractId: id,
      status: 'OFFSET_RECORDED',
      operatingBalanceVnd: '0',
      depositBalanceVnd: '200',
      entryIds: [other],
    });
    const response = await post('/closeout/offsets?tenantId=' + id, {
      operationKey: id,
      contractId: id,
      expectedVersion: 1,
      amountVnd: '100',
      reason: 'Synthetic evidence',
      evidenceKey: 'synthetic',
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { status: 'OFFSET_RECORDED', operatingBalanceVnd: '0' },
    });
  });
  it('requires authentication before reading financial data', async () => {
    expect((await fetch(`${base}/ledger/summary`)).status).toBe(401);
    expect(ledger.summary).not.toHaveBeenCalled();
  });
  it.each([
    'SELLER_STAFF',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
  ] as AuthRole[])('denies all financial reads to %s', async (role) => {
    iam.authenticate.mockResolvedValue(actor(role));
    for (const path of [
      '/ledger',
      '/ledger/summary',
      '/statements',
      `/statements/${id}`,
      `/statements/${id}/lines`,
    ]) {
      expect((await fetch(`${base}${path}`, { headers })).status).toBe(403);
    }
    expect(ledger.entries).not.toHaveBeenCalled();
    expect(ledger.summary).not.toHaveBeenCalled();
    expect(payouts.list).not.toHaveBeenCalled();
    expect(payouts.detail).not.toHaveBeenCalled();
    expect(payouts.lines).not.toHaveBeenCalled();
  });
  it.each(['SELLER_OWNER', 'ORCA_ADMIN', 'ORCA_ACCOUNTANT'] as AuthRole[])(
    'returns standard statement pagination for %s',
    async (role) => {
      iam.authenticate.mockResolvedValue(actor(role));
      const response = await fetch(`${base}/statements`, { headers });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        success: true,
        data: [],
        meta: { pagination: { hasNext: false, nextCursor: null } },
      });
    },
  );
  it('rejects unbounded paging, client actor and malformed references before use cases', async () => {
    for (const query of [
      'limit=101',
      'cursor=bad',
      `actorId=${id}`,
      'accountKind=DEPOSIT',
    ]) {
      expect(
        (await fetch(`${base}/statements?${query}`, { headers })).status,
      ).toBe(400);
    }
    expect((await post('/statements/not-a-uuid/confirm')).status).toBe(400);
    expect(
      (
        await post(`/statements/${id}/confirm`, {
          operationKey: id,
          version: 0,
        })
      ).status,
    ).toBe(400);
    expect(payouts.list).not.toHaveBeenCalled();
    expect(commands.confirm).not.toHaveBeenCalled();
  });
  it('confirms through the narrow Owner action with a standard success envelope', async () => {
    const response = await post(`/statements/${id}/confirm`);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { statementId: id, status: 'CONFIRMED', version: 2 },
    });
    expect(commands.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ roles: ['SELLER_OWNER'], tenantId: id }),
      id,
      undefined,
      { operationKey: id, version: 1 },
    );
  });
  it('passes the full-line dispute reason and immutable version to its use case', async () => {
    commands.dispute.mockResolvedValue({
      statementId: id,
      status: 'SENT',
      version: 1,
      disputeId: other,
    });
    expect(
      (
        await post(`/statements/${id}/lines/${other}/disputes`, {
          operationKey: id,
          version: 1,
          reason: 'Incorrect fee',
        })
      ).status,
    ).toBe(201);
    expect(commands.dispute).toHaveBeenCalledWith(
      expect.objectContaining({ roles: ['SELLER_OWNER'] }),
      id,
      other,
      undefined,
      { operationKey: id, version: 1, reason: 'Incorrect fee' },
    );
  });
  it.each(['ORCA_ADMIN', 'ORCA_ACCOUNTANT', 'SELLER_STAFF'] as AuthRole[])(
    'denies Owner review to %s',
    async (role) => {
      iam.authenticate.mockResolvedValue(actor(role));
      expect((await post(`/statements/${id}/confirm`)).status).toBe(403);
      expect(
        (
          await post(`/statements/${id}/lines/${other}/disputes`, {
            operationKey: id,
            version: 1,
            reason: 'Incorrect fee',
          })
        ).status,
      ).toBe(403);
      expect(commands.confirm).not.toHaveBeenCalled();
      expect(commands.dispute).not.toHaveBeenCalled();
    },
  );
  it.each(['SELLER_OWNER', 'ORCA_ADMIN', 'SELLER_STAFF'] as AuthRole[])(
    'denies Accountant mutations to %s',
    async (role) => {
      iam.authenticate.mockResolvedValue(actor(role));
      for (const action of [
        'send',
        'approve',
        'transfers',
        'transfer-evidence',
        `disputes/${other}/resolve`,
      ]) {
        expect((await post(`/statements/${id}/${action}`)).status).toBe(403);
      }
      for (const name of [
        'send',
        'approve',
        'pay',
        'uploadEvidence',
        'resolve',
      ] as const)
        expect(commands[name]).not.toHaveBeenCalled();
    },
  );
  it('maps a stale version to 409 with its typed code and no raw database error', async () => {
    commands.confirm.mockRejectedValue(
      new ApplicationError({
        category: 'CONFLICT',
        code: 'COMMERCIAL.PAYOUT_VERSION_CONFLICT',
        message: 'Reload the statement.',
      }),
    );
    const response = await post(`/statements/${id}/confirm`);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: 'COMMERCIAL.PAYOUT_VERSION_CONFLICT', statusCode: 409 },
    });
  });
  it('requires evidence and an actual timestamp to record a cash withdrawal transfer', async () => {
    iam.authenticate.mockResolvedValue(actor('ORCA_ACCOUNTANT'));
    expect(
      (
        await post(`/cash-withdrawals/${id}/transfer?tenantId=${other}`, {
          bankReference: 'SYNTHETIC',
        })
      ).status,
    ).toBe(400);
    expect(withdrawals.record).not.toHaveBeenCalled();
  });
  it('retires direct statement approval and transfer for Accountant', async () => {
    iam.authenticate.mockResolvedValue(actor('ORCA_ACCOUNTANT'));
    expect((await post(`/statements/${id}/approve`)).status).toBe(410);
    expect(
      (
        await post(`/statements/${id}/transfers`, {
          operationKey: id,
          version: 1,
          amountVnd: '900',
          bankReference: 'SYNTHETIC',
          evidenceKey: 'synthetic-key',
          transferredAt: '2026-11-04T02:00:00+07:00',
        })
      ).status,
    ).toBe(410);
    expect(commands.approve).not.toHaveBeenCalled();
    expect(commands.pay).not.toHaveBeenCalled();
  });
  it('accepts an integer withdrawal from the Owner and refuses Accountant creation', async () => {
    const payload = {
      operationKey: id,
      bankAccountId: other,
      amountVnd: '798000',
    };
    iam.authenticate.mockResolvedValue(actor('ORCA_ACCOUNTANT'));
    expect((await post('/cash-withdrawals', payload)).status).toBe(403);
    expect(withdrawals.request).not.toHaveBeenCalled();
    iam.authenticate.mockResolvedValue(actor('SELLER_OWNER'));
    expect(
      (await post('/cash-withdrawals', { ...payload, amountVnd: '1.5' }))
        .status,
    ).toBe(400);
    expect(withdrawals.request).not.toHaveBeenCalled();
    withdrawals.request.mockResolvedValue({ id, status: 'REQUESTED' });
    expect((await post('/cash-withdrawals', payload)).status).toBe(201);
    expect(withdrawals.request).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: id }),
      expect.objectContaining(payload),
    );
  });
  it.each(['2026-11-04', '2026-11-04T02:00:00', 'invalid'])(
    'rejects an ambiguous transfer timestamp %s before its use case',
    async (transferredAt) => {
      iam.authenticate.mockResolvedValue(actor('ORCA_ACCOUNTANT'));
      const response = await post(
        `/cash-withdrawals/${id}/transfer?tenantId=${other}`,
        {
          bankReference: 'SYNTHETIC',
          evidenceKey: 'synthetic-key',
          transferredAt,
        },
      );
      expect(response.status).toBe(400);
      expect(withdrawals.record).not.toHaveBeenCalled();
    },
  );
  it('documents mutations and restricts target query parameters in Swagger', () => {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().build(),
    );
    const target = document.paths['/v1/billing/statements/{id}']?.get;
    expect(target?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'tenantId', in: 'query' }),
      ]),
    );
    expect(JSON.stringify(target?.parameters)).not.toMatch(
      /"name":"(limit|cursor)"/,
    );
    expect(
      document.components?.schemas?.['PayoutStatementDetailDto'],
    ).toMatchObject({
      properties: { review: expect.anything(), transfer: expect.anything() },
    });
    expect(
      document.components?.schemas?.['PayoutReviewSummaryDto'],
    ).toMatchObject({
      properties: { disputedCreditsVnd: { type: 'string' } },
    });
    expect(
      document.components?.schemas?.['PayoutTransferViewDto'],
    ).toBeDefined();
    expect(
      JSON.stringify(document.components?.schemas?.['PayoutTransferViewDto']),
    ).not.toContain('evidenceKey');
    expect(
      document.paths['/v1/billing/statements/{id}/confirm']?.post?.responses,
    ).toHaveProperty('201');
    expect(
      document.paths['/v1/billing/statements/{id}/transfers']?.post
        ?.requestBody,
    ).toBeDefined();
  });
});
