import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';

import {
  CommercialLifecycleService,
  CommercialUsageService,
  OnboardingInvoiceService,
  PlanCatalogService,
  SellerContractService,
} from '@orca/billing';
import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import {
  AuthGuard,
  IamService,
  OrcaActionGuard,
  type AuthPrincipal,
  type OrcaRole,
} from '@orca/iam';
import { PrivateArtifactStorage } from '@orca/uploads';

import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { CommercialController } from './commercial.controller';

const id = '13020001-0000-4000-8000-000000000001';
const foreignId = '13020002-0000-4000-8000-000000000001';
const roles: readonly OrcaRole[] = [
  'ORCA_ADMIN',
  'OPS_DISPATCHER',
  'WAREHOUSE_MANAGER',
  'WAREHOUSE_STAFF',
  'ORCA_ACCOUNTANT',
  'SELLER_OWNER',
  'SELLER_STAFF',
];
const readers: readonly OrcaRole[] = [
  'ORCA_ADMIN',
  'ORCA_ACCOUNTANT',
  'SELLER_OWNER',
];
function actor(role: OrcaRole): AuthPrincipal {
  const seller = role.startsWith('SELLER');
  return {
    userId: id,
    sessionId: id,
    tenantId: seller ? id : null,
    actorScope: seller ? 'TENANT' : 'PLATFORM',
    roles: [role],
    permissions: [],
    warehouseIds: [id],
    email: 'audit@example.test',
    fullName: 'Synthetic audit actor',
    phone: null,
    avatarUrl: null,
  };
}
const signed = {
  downloadUrl: 'https://storage.example.test/private.pdf',
  expiresInSeconds: 300,
};
// Real services, HTTP guards and mappers; only persistence/provider/storage ports are faked.
describe('SS-1302 commercial artifact authorization and projection', () => {
  let app: INestApplication, base: string;
  const iam = { authenticate: jest.fn() };
  const storage = { download: jest.fn() };
  const tx = {
    contractSigningRequest: { findFirst: jest.fn() },
    sellerContract: { findFirst: jest.fn() },
    commercialAgreement: { findFirst: jest.fn() },
  };
  const db = {
    withOrcaActor: jest.fn(
      (
        _context: OrcaDatabaseContext,
        run: (client: typeof tx) => Promise<unknown>,
      ) => run(tx),
    ),
  };
  const headers = { authorization: 'Bearer synthetic-audit-token' };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CommercialController],
      providers: [
        SellerContractService,
        PlanCatalogService,
        OrcaActionGuard,
        I18nMessageService,
        { provide: IamService, useValue: iam },
        { provide: PrismaService, useValue: db },
        { provide: PrivateArtifactStorage, useValue: storage },
        { provide: ConfigService, useValue: {} },
        ...[
          CommercialLifecycleService,
          CommercialUsageService,
          OnboardingInvoiceService,
        ].map((provide) => ({ provide, useValue: {} })),
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_FILTER, useClass: HttpExceptionFilter },
        { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
      ],
    })
      .useMocker(() => ({}))
      .compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/v1/commercial`;
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    iam.authenticate.mockResolvedValue(actor('SELLER_OWNER'));
    storage.download.mockResolvedValue(signed);
    tx.contractSigningRequest.findFirst.mockResolvedValue({
      id,
      contractId: id,
      status: 'COMPLETED',
      errorCode: null,
      completedAt: new Date('2026-10-14T00:00:00Z'),
      signedPdfKey: 'synthetic-signed',
      historyKey: 'synthetic-history',
      originalPdfKey: 'synthetic-original',
      accessToken: 'private-marker',
      signerEmail: 'private-marker',
      snapshot: { secret: 'private-marker' },
    });
    tx.sellerContract.findFirst.mockResolvedValue({
      signedEvidenceKey: 'synthetic-contract',
      secret: 'private-marker',
    });
    tx.commercialAgreement.findFirst.mockResolvedValue({
      originalPdfKey: 'synthetic-preview',
    });
  });
  for (const route of [
    `signing-requests/${id}/original-pdf`,
    `signing-requests/${id}/signed-pdf`,
    `signing-requests/${id}/history`,
    `tenants/${id}/contracts/${id}/signed-pdf`,
    `agreements/${id}/preview`,
  ]) {
    it.each(roles)(
      `enforces role %s before signing download ${route}`,
      async (role) => {
        iam.authenticate.mockResolvedValue(actor(role));
        const response = await fetch(`${base}/${route}`, { headers });
        expect(response.status).toBe(readers.includes(role) ? 200 : 403);
        if (readers.includes(role)) {
          expect(response.headers.get('cache-control')).toBe('no-store');
          const body: unknown = await response.json();
          expect(body).toMatchObject({ success: true, data: signed });
          expect(
            typeof body === 'object' && body !== null && 'data' in body
              ? body.data
              : null,
          ).toEqual(signed);
          expect(storage.download).toHaveBeenCalledTimes(1);
        } else {
          expect(db.withOrcaActor).not.toHaveBeenCalled();
          expect(storage.download).not.toHaveBeenCalled();
        }
      },
    );
  }
  it('rejects a foreign seller before persistence or storage', async () => {
    const response = await fetch(
      `${base}/tenants/${foreignId}/contracts/${id}/signed-pdf`,
      { headers },
    );
    expect(response.status).toBe(403);
    expect(db.withOrcaActor).not.toHaveBeenCalled();
    expect(storage.download).not.toHaveBeenCalled();
  });
  it('queries signing evidence with own seller and completed state', async () => {
    await fetch(`${base}/signing-requests/${id}/signed-pdf`, { headers });
    expect(tx.contractSigningRequest.findFirst).toHaveBeenCalledWith({
      where: { id, tenantId: id, status: 'COMPLETED' },
      select: { signedPdfKey: true, historyKey: true, originalPdfKey: true },
    });
  });
  it.each(readers)('scopes custom draft evidence for %s', async (role) => {
    iam.authenticate.mockResolvedValue(actor(role));
    const response = await fetch(
      `${base}/tenants/${id}/contracts/${id}/signed-pdf`,
      { headers },
    );
    expect(response.status).toBe(200);
    expect(tx.sellerContract.findFirst).toHaveBeenCalledWith({
      where: {
        id,
        tenantId: id,
        OR:
          role === 'ORCA_ADMIN'
            ? [
                { status: { not: 'DRAFT' } },
                { status: 'DRAFT', contractKind: 'CUSTOM' },
              ]
            : [{ status: { not: 'DRAFT' } }],
      },
      select: { signedEvidenceKey: true },
    });
  });
  it('never signs missing or scoped-out evidence', async () => {
    tx.contractSigningRequest.findFirst.mockResolvedValue(null);
    const response = await fetch(`${base}/signing-requests/${id}/signed-pdf`, {
      headers,
    });
    expect(response.status).toBe(404);
    expect(storage.download).not.toHaveBeenCalled();
  });
  it('revocation denies the next download without issuing another URL', async () => {
    expect(
      (await fetch(`${base}/signing-requests/${id}/signed-pdf`, { headers }))
        .status,
    ).toBe(200);
    iam.authenticate.mockResolvedValue(actor('SELLER_STAFF'));
    expect(
      (await fetch(`${base}/signing-requests/${id}/signed-pdf`, { headers }))
        .status,
    ).toBe(403);
    expect(storage.download).toHaveBeenCalledTimes(1);
  });
  it('returns exact signing-status fields without signer, snapshot or provider secrets', async () => {
    const response = await fetch(`${base}/signing-requests/${id}`, { headers });
    const body: unknown = await response.json();
    expect(response.status).toBe(200);
    expect(
      typeof body === 'object' && body !== null && 'data' in body
        ? body.data
        : null,
    ).toEqual({
      id,
      contractId: id,
      status: 'COMPLETED',
      errorCode: null,
      completedAt: '2026-10-14T00:00:00.000Z',
      hasEvidence: true,
    });
    expect(JSON.stringify(body)).not.toContain('private-marker');
  });
  it.each(['ORCA_ADMIN', 'ORCA_ACCOUNTANT'] as const)(
    'does not let %s obtain an Owner signing session',
    async (role) => {
      iam.authenticate.mockResolvedValue(actor(role));
      const response = await fetch(`${base}/signing-requests/${id}/session`, {
        method: 'POST',
        headers,
      });
      expect(response.status).toBe(403);
      if (role === 'ORCA_ADMIN') {
        expect(db.withOrcaActor).toHaveBeenCalledWith(
          expect.objectContaining({
            actorScope: 'PLATFORM',
            platformUserId: id,
            action: 'contract.read',
          }),
          expect.any(Function),
        );
        expect(tx.contractSigningRequest.findFirst).toHaveBeenCalledWith({
          where: { id, status: 'IN_PROGRESS' },
        });
      } else {
        expect(db.withOrcaActor).not.toHaveBeenCalled();
      }
    },
  );
  it('rejects anonymous artifact reads before storage', async () => {
    const response = await fetch(`${base}/signing-requests/${id}/signed-pdf`);
    expect(response.status).toBe(401);
    expect(storage.download).not.toHaveBeenCalled();
  });
});
