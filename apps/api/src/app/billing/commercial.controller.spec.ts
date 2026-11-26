import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import {
  BankReceiptService,
  CommercialLifecycleService,
  CommercialUsageService,
  CustomContractService,
  OnboardingInvoiceService,
  MockOnboardingPaymentService,
  PlanCatalogService,
  SellerContractService,
  SigningReconciliationService,
} from '@orca/billing';
import type { PrismaService } from '@orca/db';
import {
  AuthGuard,
  IamService,
  OrcaActionGuard,
  type AuthPrincipal,
  type AuthRole,
  type PlatformStaffService,
} from '@orca/iam';
import type { PrivateArtifactStorage } from '@orca/uploads';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { CommercialController } from './commercial.controller';
import { CommercialAdminController } from './commercial-admin.controller';

const tenantId = '99000001-0000-4000-8000-000000000001';
const id = '99000002-0000-4000-8000-000000000001';
const owner: AuthPrincipal = {
  userId: id,
  tenantId,
  sessionId: '99000003-0000-4000-8000-000000000001',
  actorScope: 'TENANT',
  roles: ['SELLER_OWNER'],
  permissions: [],
  email: 'owner@example.test',
  fullName: 'Owner',
  phone: null,
  avatarUrl: null,
};
function principal(role: AuthRole): AuthPrincipal {
  return {
    ...owner,
    roles: [role],
    actorScope: role.startsWith('SELLER_') ? 'TENANT' : 'PLATFORM',
    tenantId: role.startsWith('SELLER_') ? tenantId : null,
  };
}

describe('SS-990 HTTP security and envelope', () => {
  let app: INestApplication, baseUrl: string;
  const iam = { authenticate: jest.fn() };
  const contracts = {
    contracts: jest.fn(),
    startSigning: jest.fn(),
    signingSession: jest.fn(),
    evidence: jest.fn(),
  };
  const mockPayments = { pay: jest.fn() };
  const planWriteTransaction = jest.fn();
  const planService = new PlanCatalogService(
    { withOrcaActor: planWriteTransaction } as unknown as PrismaService,
    {} as ConstructorParameters<typeof PlanCatalogService>[1],
    {} as PrivateArtifactStorage,
    new ConfigService(),
    {} as PlatformStaffService,
  );
  const plans = {
    list: jest.fn(),
    createVersion: jest.fn(planService.createVersion.bind(planService)),
    publishedTerms: jest.fn(),
  };
  const planVersion = {
    expectedVersionNo: 0,
    code: 'BASIC',
    name: 'Basic',
    monthlyFeeVnd: '4000000',
    salesOrderAllowance: 500,
    warehouseAllowance: 1,
    storageAllowanceM3: '10',
  };
  const bank = { post: jest.fn() };
  const customs = {
    inquiries: jest.fn(),
    inquire: jest.fn(),
    pendingInquirySellers: jest.fn(),
  };
  const lifecycle = {
    setService: jest.fn(),
    finalizeClosure: jest.fn(),
    rejectPlanChange: jest.fn(),
    requestPlanChange: jest.fn(),
  };
  const authorization = {
    authorization: 'Bearer synthetic-test-token',
    'content-type': 'application/json',
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CommercialController, CommercialAdminController],
      providers: [
        { provide: MockOnboardingPaymentService, useValue: mockPayments },
        { provide: IamService, useValue: iam },
        { provide: SellerContractService, useValue: contracts },
        { provide: BankReceiptService, useValue: bank },
        { provide: CustomContractService, useValue: customs },
        { provide: CommercialLifecycleService, useValue: lifecycle },
        { provide: PlanCatalogService, useValue: plans },
        ...[
          OnboardingInvoiceService,
          CommercialUsageService,
          SigningReconciliationService,
        ].map((provide) => ({ provide, useValue: {} })),
        OrcaActionGuard,
        I18nMessageService,
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/commercial`;
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    plans.createVersion.mockImplementation(
      planService.createVersion.bind(planService),
    );
    iam.authenticate.mockResolvedValue(owner);
    contracts.contracts.mockResolvedValue({
      contracts: [],
      signingRequests: [],
      currentContractId: null,
      serviceStatus: 'PENDING_ACTIVATION',
      serviceVersion: 1,
    });
    contracts.startSigning.mockResolvedValue({
      id,
      contractId: id,
      status: 'PREPARING',
      errorCode: null,
      completedAt: null,
      hasEvidence: false,
    });
  });
  it('rejects unknown included service codes without opening a write transaction', async () => {
    iam.authenticate.mockResolvedValue(principal('ORCA_ADMIN'));
    const response = await fetch(`${baseUrl}/plan-versions`, {
      method: 'POST',
      headers: authorization,
      body: JSON.stringify({
        ...planVersion,
        effectiveFrom: '2026-11-01',
        includedServices: ['Free packing'],
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      success: false,
      error: {
        code: 'COMMERCIAL.INVALID_INCLUDED_SERVICE_CODE',
        details: { field: 'includedServices' },
      },
    });
    expect(plans.createVersion).toHaveBeenCalledTimes(1);
    expect(planWriteTransaction).not.toHaveBeenCalled();
  });
  it.each(['PICK_PACK_ORDER', [42], { inboundCartonAllowance: '5' }])(
    'rejects malformed includedServices %p at the transport boundary',
    async (includedServices) => {
      iam.authenticate.mockResolvedValue(principal('ORCA_ADMIN'));
      const response = await fetch(`${baseUrl}/plan-versions`, {
        method: 'POST',
        headers: authorization,
        body: JSON.stringify({
          ...planVersion,
          effectiveFrom: '2026-11-01',
          includedServices,
        }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ success: false });
      expect(plans.createVersion).not.toHaveBeenCalled();
      expect(planWriteTransaction).not.toHaveBeenCalled();
    },
  );
  it.each(['SELLER_OWNER', 'ORCA_ACCOUNTANT'] as const)(
    'denies %s the Admin service options and plan creation',
    async (role) => {
      iam.authenticate.mockResolvedValue(principal(role));
      const response = await fetch(`${baseUrl}/published-terms`, {
        headers: authorization,
      });
      expect(response.status).toBe(403);
      const write = await fetch(`${baseUrl}/plan-versions`, {
        method: 'POST',
        headers: authorization,
        body: JSON.stringify({
          ...planVersion,
          effectiveFrom: '2026-11-01',
          includedServices: [],
        }),
      });
      expect(write.status).toBe(403);
      expect(plans.publishedTerms).not.toHaveBeenCalled();
      expect(plans.createVersion).not.toHaveBeenCalled();
    },
  );
  it('validates and routes the Admin rejection with seller resource scope', async () => {
    iam.authenticate.mockResolvedValue(principal('ORCA_ADMIN'));
    lifecycle.rejectPlanChange.mockResolvedValue({
      id,
      status: 'REJECTED',
      effectiveOn: '2026-11-01',
    });
    const response = await fetch(
      `${baseUrl}/tenants/${tenantId}/plan-changes/${id}/reject`,
      {
        method: 'POST',
        headers: authorization,
        body: JSON.stringify({
          expectedVersion: 2,
          reason: 'Missed approval cutoff',
        }),
      },
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { id, status: 'REJECTED' },
    });
    expect(lifecycle.rejectPlanChange).toHaveBeenCalledWith(
      principal('ORCA_ADMIN'),
      tenantId,
      id,
      { expectedVersion: 2, reason: 'Missed approval cutoff' },
    );
    const invalid = await fetch(
      `${baseUrl}/tenants/${tenantId}/plan-changes/${id}/reject`,
      {
        method: 'POST',
        headers: authorization,
        body: JSON.stringify({ expectedVersion: 0, reason: 'x' }),
      },
    );
    expect(invalid.status).toBe(400);
    const blank = await fetch(
      `${baseUrl}/tenants/${tenantId}/plan-changes/${id}/reject`,
      {
        method: 'POST',
        headers: authorization,
        body: JSON.stringify({ expectedVersion: 2, reason: '     ' }),
      },
    );
    expect(blank.status).toBe(400);
    expect(lifecycle.rejectPlanChange).toHaveBeenCalledTimes(1);
  });
  it('requires authentication before exposing commercial state', async () => {
    const response = await fetch(`${baseUrl}/contracts`);
    const body = await response.json();
    expect(response.status).toBe(401);
    expect(body).toMatchObject({
      success: false,
      error: { code: 'AUTH.UNAUTHENTICATED', statusCode: 401 },
    });
    expect(contracts.contracts).not.toHaveBeenCalled();
  });
  it('returns own submitted inquiries with the success envelope and authenticated seller scope', async () => {
    customs.inquiries.mockResolvedValue({
      inquiries: [
        {
          operationKey: id,
          message: 'Synthetic request',
          submittedAt: '2026-10-15T00:00:00.000Z',
        },
      ],
    });
    const response = await fetch(`${baseUrl}/custom-inquiries`, {
      headers: authorization,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { inquiries: [{ operationKey: id, message: 'Synthetic request' }] },
    });
    expect(customs.inquiries).toHaveBeenCalledWith(owner);
  });
  it('denies Seller Staff from reading custom inquiry content', async () => {
    iam.authenticate.mockResolvedValue(principal('SELLER_STAFF'));
    const response = await fetch(`${baseUrl}/custom-inquiries`, {
      headers: authorization,
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      success: false,
      error: { code: 'AUTH.FORBIDDEN', statusCode: 403 },
    });
    expect(customs.inquiries).not.toHaveBeenCalled();
  });
  it('validates the Admin inbox cursor before querying pending sellers', async () => {
    iam.authenticate.mockResolvedValue(principal('ORCA_ADMIN'));
    customs.pendingInquirySellers.mockResolvedValue({
      sellers: [],
      nextCursor: null,
    });
    const path = `${baseUrl}/custom-inquiries/pending-sellers`;
    const invalid = await fetch(`${path}?cursor=invalid`, {
      headers: authorization,
    });
    expect(invalid.status).toBe(400);
    expect(customs.pendingInquirySellers).not.toHaveBeenCalled();

    const valid = await fetch(path, { headers: authorization });
    expect(valid.status).toBe(200);
    await expect(valid.json()).resolves.toMatchObject({
      success: true,
      data: { sellers: [], nextCursor: null },
    });
  });
  it.each([
    'SELLER_OWNER',
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
    'ORCA_ACCOUNTANT',
  ] as AuthRole[])('applies contract privacy for role %s', async (role) => {
    iam.authenticate.mockResolvedValue(principal(role));
    const response = await fetch(`${baseUrl}/tenants/${tenantId}/contracts`, {
      headers: authorization,
    });
    expect(response.status).toBe(
      ['SELLER_OWNER', 'ORCA_ADMIN', 'ORCA_ACCOUNTANT'].includes(role)
        ? 200
        : 403,
    );
    if (response.status === 403)
      expect(contracts.contracts).not.toHaveBeenCalled();
  });
  it('denies a direct foreign seller ID before the service is invoked', async () => {
    const response = await fetch(
      `${baseUrl}/tenants/99000001-0000-4000-8000-000000000002/contracts`,
      { headers: authorization },
    );
    expect(response.status).toBe(403);
    expect(contracts.contracts).not.toHaveBeenCalled();
  });
  it('creates a durable PREPARING reference in the standard success envelope', async () => {
    const response = await fetch(`${baseUrl}/signing-requests`, {
      method: 'POST',
      headers: authorization,
      body: JSON.stringify({
        agreementId: id,
        agreementVersionRef: 'V1',
        operationKey: id,
      }),
    });
    const body = await response.json();
    expect(response.status).toBe(201);
    expect(body).toMatchObject({
      success: true,
      data: { id, status: 'PREPARING' },
      meta: { path: '/api/v1/commercial/signing-requests' },
    });
    if (!body || typeof body !== 'object' || !('data' in body))
      throw new Error('Missing success payload');
    expect(body.data).not.toHaveProperty('signerEmail');
    expect(body.data).not.toHaveProperty('snapshot');
  });
  it('rejects a forged tenant or completed status in the signing body', async () => {
    const response = await fetch(`${baseUrl}/signing-requests`, {
      method: 'POST',
      headers: authorization,
      body: JSON.stringify({
        agreementId: id,
        agreementVersionRef: 'V1',
        operationKey: id,
        tenantId,
        status: 'COMPLETED',
      }),
    });
    expect(response.status).toBe(400);
    expect(contracts.startSigning).not.toHaveBeenCalled();
  });
  it('keeps Accountant receipt posting separate from Admin service controls', async () => {
    iam.authenticate.mockResolvedValue(principal('ORCA_ACCOUNTANT'));
    const response = await fetch(
      `${baseUrl}/tenants/${tenantId}/service-status`,
      {
        method: 'POST',
        headers: authorization,
        body: JSON.stringify({
          status: 'ACTIVE',
          expectedVersion: 1,
          reason: 'Test',
        }),
      },
    );
    expect(response.status).toBe(403);
    expect(lifecycle.setService).not.toHaveBeenCalled();
  });
  it('does not let Admin post a bank receipt', async () => {
    iam.authenticate.mockResolvedValue(principal('ORCA_ADMIN'));
    const response = await fetch(
      `${baseUrl}/tenants/${tenantId}/invoices/${id}/bank-receipts`,
      { method: 'POST', headers: authorization, body: JSON.stringify({}) },
    );
    expect(response.status).toBe(403);
    expect(bank.post).not.toHaveBeenCalled();
  });
  it('posts a mock payment for the authenticated Owner with a validated contract reference', async () => {
    mockPayments.pay.mockResolvedValue({
      contractId: id,
      serviceStatus: 'ACTIVE',
      serviceVersion: 2,
    });
    const response = await fetch(`${baseUrl}/mock-payments`, {
      method: 'POST',
      headers: authorization,
      body: JSON.stringify({ contractId: id }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { serviceStatus: 'ACTIVE', serviceVersion: 2 },
    });
    expect(mockPayments.pay).toHaveBeenCalledWith(owner, id);
  });
  it.each([
    'SELLER_STAFF',
    'ORCA_ADMIN',
    'ORCA_ACCOUNTANT',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
  ] as AuthRole[])('denies mock payment for %s', async (role) => {
    iam.authenticate.mockResolvedValue(principal(role));
    const response = await fetch(`${baseUrl}/mock-payments`, {
      method: 'POST',
      headers: authorization,
      body: JSON.stringify({ contractId: id }),
    });
    expect(response.status).toBe(403);
    expect(mockPayments.pay).not.toHaveBeenCalled();
  });
  it('rejects forged payment amounts or seller IDs in the mock payment body', async () => {
    const response = await fetch(`${baseUrl}/mock-payments`, {
      method: 'POST',
      headers: authorization,
      body: JSON.stringify({ contractId: id, tenantId, amountVnd: '1' }),
    });
    expect(response.status).toBe(400);
    expect(mockPayments.pay).not.toHaveBeenCalled();
  });
  it('does not expose a ReturnUrl endpoint that posts funds', async () => {
    const response = await fetch(`${baseUrl}/payment-return`, {
      method: 'POST',
      headers: authorization,
      body: '{}',
    });
    expect(response.status).toBe(404);
    expect(bank.post).not.toHaveBeenCalled();
  });

  it('forwards optional warehouseIds in signing-requests and plan-changes and exposes warehouseSelectionEnabled in catalog', async () => {
    const wh1 = '99000010-0000-4000-8000-000000000001';
    plans.list.mockResolvedValue({
      plans: [],
      signingConfigured: true,
      mockPaymentsEnabled: false,
      warehouseSelectionEnabled: true,
    });
    const catalog = await fetch(`${baseUrl}/plans`, { headers: authorization });
    expect(catalog.status).toBe(200);
    expect(await catalog.json()).toMatchObject({
      success: true,
      data: { warehouseSelectionEnabled: true },
    });

    const signRes = await fetch(`${baseUrl}/signing-requests`, {
      method: 'POST',
      headers: authorization,
      body: JSON.stringify({
        agreementId: id,
        agreementVersionRef: 'V1',
        operationKey: id,
        warehouseIds: [wh1],
      }),
    });
    expect(signRes.status).toBe(201);
    expect(contracts.startSigning).toHaveBeenCalledWith(
      owner,
      expect.objectContaining({ warehouseIds: [wh1] }),
      expect.any(String),
    );

    lifecycle.requestPlanChange.mockResolvedValue({
      id,
      status: 'REQUESTED',
      effectiveOn: '2026-11-01',
    });
    const changeRes = await fetch(`${baseUrl}/plan-changes`, {
      method: 'POST',
      headers: authorization,
      body: JSON.stringify({
        planVersionId: id,
        operationKey: id,
        expectedVersion: 1,
        warehouseIds: [],
      }),
    });
    expect(changeRes.status).toBe(201);
    expect(lifecycle.requestPlanChange).toHaveBeenCalledWith(
      owner,
      expect.objectContaining({ warehouseIds: [] }),
    );
  });
});
