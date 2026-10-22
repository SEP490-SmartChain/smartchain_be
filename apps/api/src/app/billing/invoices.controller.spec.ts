import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

import { InvoiceQueryService, MonthlyInvoiceService } from '@orca/billing';
import {
  AuthGuard,
  IamService,
  type AuthPrincipal,
  type AuthRole,
} from '@orca/iam';

import { InvoicesController } from './invoices.controller';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';

const id = '00000000-0000-4000-8000-000000000001';
function actor(role: AuthRole): AuthPrincipal {
  return {
    userId: id,
    sessionId: id,
    actorScope: role.startsWith('SELLER') ? 'TENANT' : 'PLATFORM',
    tenantId: role.startsWith('SELLER') ? id : null,
    roles: [role],
    permissions: [],
    email: 'synthetic@example.test',
    fullName: 'Synthetic',
    phone: null,
    avatarUrl: null,
  };
}
describe('SS-1022 invoice HTTP contract', () => {
  let app: INestApplication, base: string;
  const iam = { authenticate: jest.fn() },
    invoices = {
      list: jest.fn(),
      detail: jest.fn(),
      lines: jest.fn(),
      pdf: jest.fn(),
      paymentInstructions: jest.fn(),
    },
    monthly = { close: jest.fn() };
  const headers = {
    authorization: 'Bearer synthetic-token',
    'content-type': 'application/json',
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [InvoicesController],
      providers: [
        { provide: IamService, useValue: iam },
        { provide: InvoiceQueryService, useValue: invoices },
        { provide: MonthlyInvoiceService, useValue: monthly },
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
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/billing`;
  });
  afterAll(async () => {
    await app?.close();
  });
  beforeEach(() => {
    jest.resetAllMocks();
    iam.authenticate.mockResolvedValue(actor('SELLER_OWNER'));
    invoices.list.mockResolvedValue({
      items: [],
      pagination: { limit: 20, hasNext: false, nextCursor: null },
    });
  });
  it('requires authentication before invoice access', async () => {
    expect((await fetch(`${base}/invoices`)).status).toBe(401);
    expect(invoices.list).not.toHaveBeenCalled();
  });
  it.each([
    'SELLER_STAFF',
    'OPS_DISPATCHER',
    'WAREHOUSE_MANAGER',
    'WAREHOUSE_STAFF',
  ] as AuthRole[])('denies invoice payloads to %s', async (role) => {
    iam.authenticate.mockResolvedValue(actor(role));
    expect((await fetch(`${base}/invoices`, { headers })).status).toBe(403);
    expect(invoices.list).not.toHaveBeenCalled();
  });
  it.each(['SELLER_OWNER', 'ORCA_ADMIN', 'ORCA_ACCOUNTANT'] as AuthRole[])(
    'returns standard pagination for %s',
    async (role) => {
      iam.authenticate.mockResolvedValue(actor(role));
      const r = await fetch(`${base}/invoices`, { headers });
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({
        success: true,
        data: [],
        meta: { pagination: { limit: 20, hasNext: false, nextCursor: null } },
      });
    },
  );
  it('rejects unbounded paging and malformed month before persistence', async () => {
    for (const query of [
      'limit=101',
      'month=2026-13',
      'cursor=invalid',
      'actorId=' + id,
    ])
      expect(
        (await fetch(`${base}/invoices?${query}`, { headers })).status,
      ).toBe(400);
    expect(invoices.list).not.toHaveBeenCalled();
  });
  it('exports binary PDF with private cache headers and no JSON envelope', async () => {
    invoices.pdf.mockResolvedValue(Buffer.from('%PDF-1.4\nsynthetic invoice'));
    const r = await fetch(`${base}/invoices/${id}/pdf`, { headers });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('application/pdf');
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(await r.text()).toBe('%PDF-1.4\nsynthetic invoice');
  });
  it.each(['', '/pdf'])(
    'rejects list-only parameters on invoice target %s',
    async (suffix) => {
      for (const query of [
        'limit=20',
        `cursor=${id}`,
        'month=2026-10',
        'documentType=SERVICE',
      ]) {
        expect(
          (await fetch(`${base}/invoices/${id}${suffix}?${query}`, { headers }))
            .status,
        ).toBe(400);
      }
      expect(invoices.detail).not.toHaveBeenCalled();
      expect(invoices.pdf).not.toHaveBeenCalled();
    },
  );
  it('keeps the validated seller target on detail and PDF', async () => {
    iam.authenticate.mockResolvedValue(actor('ORCA_ACCOUNTANT'));
    invoices.detail.mockResolvedValue({ id });
    invoices.pdf.mockResolvedValue(Buffer.from('%PDF-1.4\nsynthetic invoice'));
    for (const suffix of ['', '/pdf']) {
      expect(
        (
          await fetch(`${base}/invoices/${id}${suffix}?tenantId=${id}`, {
            headers,
          })
        ).status,
      ).toBe(200);
    }
    expect(invoices.detail).toHaveBeenCalledWith(
      expect.objectContaining({ roles: ['ORCA_ACCOUNTANT'] }),
      id,
      id,
    );
    expect(invoices.pdf).toHaveBeenCalledWith(
      expect.objectContaining({ roles: ['ORCA_ACCOUNTANT'] }),
      id,
      id,
    );
  });
  it('allows only Owner payment instructions and never calls a posting service', async () => {
    invoices.paymentInstructions.mockResolvedValue({
      invoiceId: id,
      amountVnd: '7000000',
      method: 'VERIFIED_BANK_TRANSFER',
      verificationRequired: true,
    });
    expect(
      (await fetch(`${base}/invoices/${id}/payment-instructions`, { headers }))
        .status,
    ).toBe(200);
    iam.authenticate.mockResolvedValue(actor('ORCA_ACCOUNTANT'));
    expect(
      (await fetch(`${base}/invoices/${id}/payment-instructions`, { headers }))
        .status,
    ).toBe(403);
    expect(invoices.paymentInstructions).toHaveBeenCalledTimes(1);
  });
  it('requires Accountant authority for closure and rejects client amounts', async () => {
    const target = `${base}/tenants/${id}/periods/close`;
    expect(
      (
        await fetch(target, {
          method: 'POST',
          headers,
          body: JSON.stringify({ month: '2026-10' }),
        })
      ).status,
    ).toBe(403);
    iam.authenticate.mockResolvedValue(actor('ORCA_ACCOUNTANT'));
    monthly.close.mockResolvedValue({ invoiceIds: [id] });
    expect(
      (
        await fetch(target, {
          method: 'POST',
          headers,
          body: JSON.stringify({ month: '2026-10', amountVnd: '1' }),
        })
      ).status,
    ).toBe(400);
    const r = await fetch(target, {
      method: 'POST',
      headers,
      body: JSON.stringify({ month: '2026-10' }),
    });
    expect(r.status).toBe(201);
    expect(await r.json()).toMatchObject({
      success: true,
      data: { invoiceIds: [id] },
    });
    expect(monthly.close).toHaveBeenCalledWith(
      id,
      '2026-10',
      expect.objectContaining({ roles: ['ORCA_ACCOUNTANT'] }),
    );
  });
  it('documents fee lines and binary PDF separately in Swagger', () => {
    const docs = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('test').build(),
    );
    expect(
      docs.paths['/v1/billing/invoices/{id}/pdf']?.get?.responses['200'],
    ).toMatchObject({
      content: {
        'application/pdf': { schema: { type: 'string', format: 'binary' } },
      },
    });
    expect(docs.paths['/v1/billing/invoices/{id}/lines']?.get).toBeDefined();
    for (const suffix of ['', '/pdf']) {
      expect(
        docs.paths[`/v1/billing/invoices/{id}${suffix}`]?.get?.parameters,
      ).toEqual([
        expect.objectContaining({ in: 'path', name: 'id' }),
        expect.objectContaining({ in: 'query', name: 'tenantId' }),
      ]);
    }
    expect(docs.paths['/v1/billing/invoices']?.get?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ in: 'query', name: 'cursor' }),
        expect.objectContaining({ in: 'query', name: 'limit' }),
        expect.objectContaining({ in: 'query', name: 'month' }),
        expect.objectContaining({ in: 'query', name: 'documentType' }),
      ]),
    );
  });
});
