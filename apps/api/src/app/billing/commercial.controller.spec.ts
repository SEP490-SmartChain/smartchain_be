import 'reflect-metadata';
import type { AddressInfo } from 'node:net';

import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import {
  BankReceiptService,
  CommercialLifecycleService,
  CommercialUsageService,
  CustomContractService,
  OnboardingInvoiceService,
  PlanCatalogService,
  SellerContractService,
  SigningReconciliationService,
} from '@smartchain/billing';
import {
  AuthGuard,
  IamService,
  OrcaActionGuard,
  type AuthPrincipal,
  type AuthRole,
} from '@smartchain/iam';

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
  const bank = { post: jest.fn() };
  const lifecycle = { setService: jest.fn(), finalizeClosure: jest.fn() };
  const authorization = {
    authorization: 'Bearer synthetic-test-token',
    'content-type': 'application/json',
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CommercialController, CommercialAdminController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: SellerContractService, useValue: contracts },
        { provide: BankReceiptService, useValue: bank },
        { provide: CommercialLifecycleService, useValue: lifecycle },
        ...[
          PlanCatalogService,
          OnboardingInvoiceService,
          CommercialUsageService,
          CustomContractService,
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
  it('does not expose a ReturnUrl endpoint that posts funds', async () => {
    const response = await fetch(`${baseUrl}/payment-return`, {
      method: 'POST',
      headers: authorization,
      body: '{}',
    });
    expect(response.status).toBe(404);
    expect(bank.post).not.toHaveBeenCalled();
  });
});
