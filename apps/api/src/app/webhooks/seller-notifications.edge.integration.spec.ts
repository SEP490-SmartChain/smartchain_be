import 'reflect-metadata';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import { hash } from 'argon2';

import { PrismaService } from '@orca/db';
import { AuthGuard, IamModule, IamService } from '@orca/iam';
import {
  BillingClock,
  BillingNotificationSource,
  CloseoutSettlementService,
  InvoiceQueryService,
  LedgerQueryService,
  MonthlyInvoiceService,
  PayoutCommandService,
  PayoutQueryService,
  WeeklyPayoutService,
} from '@orca/billing';
import { SellerNotificationService } from '@orca/fanout';
import { OrderNotificationSource } from '@orca/orders';
import { PrivateArtifactStorage } from '@orca/uploads';
import { AuthController } from '../auth/auth.controller';
import { InvoicesController } from '../billing/invoices.controller';
import { LedgerPayoutController } from '../billing/ledger-payout.controller';
import {
  REHEARSAL_ACCOUNTANT,
  seedFinanceSeller,
} from '../billing/finance-rehearsal.fixture';
import { HttpExceptionFilter } from '../common/http/http-exception.filter';
import { TransformInterceptor } from '../common/http/transform.interceptor';
import { I18nMessageService } from '../common/i18n/i18n-message.service';
import { SellerNotificationsController } from './seller-notifications.controller';

function disposableUrl(name: string): string {
  const value = process.env[name];
  if (process.env['ORCA_DISPOSABLE_DB'] !== '1' || !value)
    throw new Error('Disposable runner required');
  const url = new URL(value);
  if (url.hostname !== '127.0.0.1' || !url.pathname.endsWith('_test'))
    throw new Error('Refusing project database');
  return value;
}
const enabled = process.env['SS1035_EDGE'] === '1';
(enabled ? describe : describe.skip)(
  'SS-1035 connected API / PostgreSQL RLS / n8n / Mailpit',
  () => {
    let owner: PrismaClient,
      appDb: PrismaService,
      worker: PrismaService,
      http: INestApplication,
      base: string;
    const containers: string[] = [];
    const workspace = path.resolve(__dirname, '../../../../..');
    const directory = path.join(workspace, '.nx/ss1035-connected');
    let accepted = false;
    let smtpPort: number, mailpitPort: number, redisPort: number;
    const time = new Date('2026-11-02T00:00:00Z');
    const clock = { now: () => time };
    const docker = (args: string[]) =>
      execFileSync('docker', args, {
        encoding: 'utf8',
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    function container(image: string, ports: number[], memory: number): string {
      const id = docker([
        'run',
        '--detach',
        `--memory=${memory}m`,
        `--memory-swap=${memory}m`,
        '--cpus=1',
        ...ports.flatMap((port) => ['--publish', `127.0.0.1::${port}`]),
        image,
      ]);
      containers.push(id);
      return id;
    }
    function port(id: string, internal: number): number {
      const value = docker(['port', id, `${internal}/tcp`]).match(
        /^127\.0\.0\.1:(\d+)$/,
      )?.[1];
      if (!value) throw new Error('Acceptance service must bind loopback');
      return Number(value);
    }
    async function inbox(): Promise<
      { ID: string; Subject: string; To: { Address: string }[] }[]
    > {
      const res = await fetch(
        `http://127.0.0.1:${mailpitPort}/api/v1/messages`,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        messages: { ID: string; Subject: string; To: { Address: string }[] }[];
      };
      return body.messages;
    }
    async function runEdge(email: string, denied = false): Promise<void> {
      const edgeName = `ss1035-edge-${randomUUID()}`;
      const args = [
        'run',
        '--rm',
        '--name',
        edgeName,
        '--memory=768m',
        '--memory-swap=768m',
        '--cpus=1',
        '--env',
        'NODE_OPTIONS=--max-old-space-size=512',
        '--env',
        'SS1035_EDGE=1',
        '--env',
        `SS1035_API_ORIGIN=${base.replace('127.0.0.1', 'host.docker.internal')}`,
        '--env',
        `SS1035_EMAIL=${email}`,
        '--env',
        `SS1035_SMTP_PORT=${smtpPort}`,
        '--env',
        `SS1035_EXPECT_DENIED=${denied ? '1' : '0'}`,
        '--mount',
        `type=bind,source=${path.join(workspace, 'infrastructure/n8n')},target=/fixture,readonly`,
        '--entrypoint',
        'node',
        'docker.n8n.io/n8nio/n8n:2.38.7',
        '/fixture/tests/seller-notifications.public-api.mjs',
      ];
      try {
        await new Promise<void>((resolve, reject) => {
          const child = spawn('docker', args, {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          // Suppress node output: execution failures may contain credentials or PDFs.
          let diagnostic = '';
          child.stdout.resume();
          child.stderr.on('data', (data) => {
            diagnostic += String(data);
          });
          const timer = setTimeout(() => {
            child.kill();
            reject(new Error('Edge acceptance exceeded three minutes'));
          }, 180000);
          child.once('error', reject);
          child.once('close', (code) => {
            clearTimeout(timer);
            if (code === 0) resolve();
            else
              reject(
                new Error(
                  `Connected n8n acceptance failed (${code}): ${diagnostic.slice(-1600)}`,
                ),
              );
          });
        });
      } finally {
        try {
          docker(['rm', '--force', edgeName]);
        } catch {
          /* --rm already cleaned up the owned container. */
        }
      }
    }
    beforeAll(async () => {
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        path.join(directory, 'status.json'),
        JSON.stringify({ status: 'RUNNING', synthetic: true }),
      );
      owner = new PrismaClient({
        datasources: { db: { url: disposableUrl('BILLING_TEST_OWNER_URL') } },
      });
      appDb = new PrismaService({
        datasources: { db: { url: disposableUrl('BILLING_TEST_APP_URL') } },
      });
      worker = new PrismaService({
        datasources: { db: { url: disposableUrl('BILLING_TEST_WORKER_URL') } },
      });
      expect(
        await appDb.$queryRaw`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`,
      ).toEqual([{ rolsuper: false, rolbypassrls: false }]);
      const redis = container('redis:7-alpine', [6379], 64);
      redisPort = port(redis, 6379);
      const mailpit = container('axllent/mailpit:latest', [1025, 8025], 128);
      smtpPort = port(mailpit, 1025);
      mailpitPort = port(mailpit, 8025);
      for (let attempt = 0; attempt < 30; attempt++) {
        try {
          await inbox();
          break;
        } catch {
          if (attempt === 29) throw new Error('Disposable Mailpit unavailable');
          await delay(500);
        }
      }
      const config = new ConfigService({
        NODE_ENV: 'test',
        REDIS_URL: `redis://127.0.0.1:${redisPort}`,
        PASSWORD_RESET_SECRET: 'a'.repeat(64),
        JWT_ACCESS_SECRET: 'ss1035-isolated-access-secret-only',
        JWT_REFRESH_SECRET: 'ss1035-isolated-refresh-secret-only',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: smtpPort,
        SMTP_FROM: 'notifications@example.test',
        AUTH_WEB_ORIGIN: 'https://portal.example.test',
      });
      const module = await Test.createTestingModule({
        imports: [
          BullModule.forRoot({
            connection: { host: '127.0.0.1', port: redisPort },
          }),
          IamModule,
        ],
        controllers: [
          AuthController,
          SellerNotificationsController,
          InvoicesController,
          LedgerPayoutController,
        ],
        providers: [
          { provide: ConfigService, useValue: config },
          { provide: BillingClock, useValue: clock },
          {
            provide: SellerNotificationService,
            useValue: new SellerNotificationService(
              appDb,
              [
                new BillingNotificationSource(appDb),
                new OrderNotificationSource(appDb),
              ],
              'https://portal.example.test',
              clock.now,
            ),
          },
          {
            provide: InvoiceQueryService,
            useValue: new InvoiceQueryService(appDb, clock),
          },
          {
            provide: MonthlyInvoiceService,
            useValue: new MonthlyInvoiceService(appDb, clock),
          },
          {
            provide: PayoutQueryService,
            useValue: new PayoutQueryService(appDb),
          },
          {
            provide: LedgerQueryService,
            useValue: new LedgerQueryService(appDb, clock),
          },
          PayoutCommandService,
          CloseoutSettlementService,
          {
            provide: PrivateArtifactStorage,
            useValue: { evidenceHash: async () => 'unused-synthetic-evidence' },
          },
          I18nMessageService,
          { provide: APP_GUARD, useClass: AuthGuard },
          { provide: APP_FILTER, useClass: HttpExceptionFilter },
          { provide: APP_INTERCEPTOR, useClass: TransformInterceptor },
        ],
      })
        .overrideProvider(PrismaService)
        .useValue(appDb)
        .overrideProvider(ConfigService)
        .useValue(config)
        .compile();
      http = module.createNestApplication();
      http.setGlobalPrefix('api');
      http.useGlobalPipes(
        new ValidationPipe({
          transform: true,
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      );
      await http.listen(0, '127.0.0.1');
      base = `http://127.0.0.1:${(http.getHttpServer().address() as AddressInfo).port}`;
    }, 90000);
    afterAll(async () => {
      if (!accepted)
        writeFileSync(
          path.join(directory, 'status.json'),
          JSON.stringify({ task: 'SS-1035', status: 'FAIL', synthetic: true }),
        );
      await http?.close();
      await Promise.all([
        owner?.$disconnect(),
        appDb?.$disconnect(),
        worker?.$disconnect(),
      ]);
      for (const id of containers.reverse()) docker(['rm', '--force', id]);
    }, 30000);
    it('delivers own invoice, statement and held-order messages; renews sessions and blocks staff without posting money', async () => {
      const seller = await seedFinanceSeller(owner, 'SS1035 synthetic Owner');
      const password = 'SS1035-Synthetic-Login-Only!';
      const passwordHash = await hash(password);
      await owner.user.updateMany({
        where: { tenantId: seller.tenantId },
        data: { passwordHash },
      });
      const email = seller.seller.email;
      const monthly = new MonthlyInvoiceService(worker, clock);
      const invoice = await monthly.subscribe(seller.tenantId);
      expect(invoice).toBeTruthy();
      await owner.sellerLedgerEntry.create({
        data: {
          id: randomUUID(),
          tenantId: seller.tenantId,
          accountKind: 'OPERATING',
          entryType: 'COD_CREDIT',
          signedAmountVnd: '10000000',
          sourceType: 'SYNTHETIC_HISTORICAL_SOURCE',
          sourceId: randomUUID(),
          componentKey: 'HISTORY',
          evidenceRef: 'synthetic verified historical COD',
          effectiveAt: new Date('2026-10-30'),
          postedAt: new Date('2026-10-30'),
        },
      });
      const statement = await new WeeklyPayoutService(worker, clock).generate(
        seller.tenantId,
      );
      expect(statement).toBeTruthy();
      if (!statement) throw new Error('Expected Monday statement');
      const command = http.get(PayoutCommandService);
      await command.send(
        REHEARSAL_ACCOUNTANT,
        statement.statementId,
        seller.tenantId,
        { operationKey: randomUUID(), version: 1 },
      );
      for (const status of ['ON_HOLD', 'BACKORDER'] as const) {
        const order = await owner.order.create({
          data: {
            id: randomUUID(),
            tenantId: seller.tenantId,
            externalOrderCode: randomUUID(),
            sourceChannel: 'SYNTHETIC',
            recipientName: 'Synthetic receiver',
            recipientPhone: '0900000000',
            recipientAddress: 'Synthetic test address',
            toProvinceCode: '01',
            toWardCode: 'TEST',
            codAmount: '0',
            declaredValue: '0',
            totalAmount: '0',
            customerShippingFee: '0',
            shippingFeePayer: 'SENDER',
            status,
            holdReason: status === 'ON_HOLD' ? 'RISKY_COD' : null,
            backorderSince: status === 'BACKORDER' ? time : null,
            createdAt: time,
            updatedAt: time,
          },
        });
        await owner.orderStatusHistory.create({
          data: {
            tenantId: seller.tenantId,
            orderId: order.id,
            toStatus: status,
            changedAt: time,
            changedBy: seller.seller.userId,
            actorScope: 'TENANT',
          },
        });
      }
      const ledgerBefore = await owner.sellerLedgerEntry.count({
        where: { tenantId: seller.tenantId },
      });
      const ordersBefore = await owner.order.findMany({
        where: { tenantId: seller.tenantId },
        select: { id: true, status: true },
        orderBy: { id: 'asc' },
      });
      // All business records exist and remain readable while no n8n process is running.
      const login = await fetch(`${base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password, shortSession: true }),
      });
      expect(login.status).toBe(200);
      const signed = (await login.json()) as {
        data: { accessToken: string; expiresIn: number };
      };
      expect(signed.data.expiresIn).toBe(900);
      const token = signed.data.accessToken;
      expect(
        (
          await fetch(`${base}/api/v1/billing/invoices/${invoice}`, {
            headers: { authorization: `Bearer ${token}` },
          })
        ).status,
      ).toBe(200);
      const session = await owner.refreshToken.findFirstOrThrow({
        where: { userId: seller.seller.userId },
        orderBy: { createdAt: 'desc' },
      });
      expect(session.expiresAt.getTime() - Date.now()).toBeGreaterThan(850000);
      expect(session.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(
        900000,
      );
      const invalid = await fetch(`${base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password, shortSession: 'true' }),
      });
      expect(invalid.status).toBe(400);
      await runEdge(email);
      const messages = await inbox();
      expect(messages).toHaveLength(4);
      for (const message of messages)
        expect(message.To.map((to) => to.Address)).toEqual([email]);
      let pdfs = 0;
      for (const message of messages) {
        const response = await fetch(
          `http://127.0.0.1:${mailpitPort}/api/v1/message/${message.ID}`,
        );
        const mail = (await response.json()) as {
          Text: string;
          Attachments: {
            PartID: string;
            FileName: string;
            ContentType: string;
          }[];
        };
        expect(mail.Text).toContain('https://portal.example.test/');
        for (const attachment of mail.Attachments) {
          expect(attachment.ContentType).toBe('application/pdf');
          const bytes = Buffer.from(
            await (
              await fetch(
                `http://127.0.0.1:${mailpitPort}/api/v1/message/${message.ID}/part/${attachment.PartID}`,
              )
            ).arrayBuffer(),
          );
          expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
          pdfs++;
        }
      }
      expect(pdfs).toBe(2);
      const delivered = await owner.sellerNotification.findMany({
        where: { tenantId: seller.tenantId },
        select: { status: true },
      });
      expect(delivered).toHaveLength(4);
      expect(delivered.every((row) => row.status === 'DELIVERED')).toBe(true);
      // Expire all prior sessions in the disposable fixture. The old bearer is denied;
      // replay succeeds through a new real password login, without a pasted JWT.
      await owner.refreshToken.updateMany({
        where: { userId: seller.seller.userId },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      expect(
        (
          await fetch(`${base}/api/v1/seller-notifications?family=BILLING`, {
            headers: { authorization: `Bearer ${token}` },
          })
        ).status,
      ).toBe(401);
      await runEdge(email);
      expect(await inbox()).toHaveLength(4);
      const iam = http.get(IamService);
      const newSession = await iam.login({
        email,
        password,
        rememberSession: false,
        shortSession: true,
      });
      const currentToken = newSession.accessToken;
      const other = await seedFinanceSeller(owner, 'SS1035 other seller');
      const staffSession = await iam.login({
        email: seller.staff.email,
        password,
        rememberSession: false,
        shortSession: true,
      });
      expect(
        (
          await fetch(`${base}/api/v1/seller-notifications?family=BILLING`, {
            headers: { authorization: `Bearer ${staffSession.accessToken}` },
          })
        ).status,
      ).toBe(403);
      await runEdge(seller.staff.email, true);
      expect(await inbox()).toHaveLength(4);
      expect(
        (
          await owner.payoutStatement.findUniqueOrThrow({
            where: { id: statement.statementId },
          })
        ).status,
      ).toBe('SENT');
      expect(
        (
          await owner.invoice.findUniqueOrThrow({
            where: { id: invoice ?? '' },
          })
        ).status,
      ).toBe('ISSUED');
      expect(
        await owner.sellerLedgerEntry.count({
          where: { tenantId: seller.tenantId },
        }),
      ).toBe(ledgerBefore);
      expect(
        await owner.order.findMany({
          where: { tenantId: seller.tenantId },
          select: { id: true, status: true },
          orderBy: { id: 'asc' },
        }),
      ).toEqual(ordersBefore);
      const foreign = await owner.sellerNotification.findFirstOrThrow({
        where: { tenantId: seller.tenantId },
      });
      await owner.user.update({
        where: { id: other.seller.userId },
        data: { passwordHash },
      });
      const foreignSession = await iam.login({
        email: other.seller.email,
        password,
        rememberSession: false,
        shortSession: true,
      });
      expect(
        (
          await fetch(`${base}/api/v1/billing/invoices/${invoice}/pdf`, {
            headers: { authorization: `Bearer ${foreignSession.accessToken}` },
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(`${base}/api/v1/seller-notifications/${foreign.id}`, {
            headers: { authorization: `Bearer ${foreignSession.accessToken}` },
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(`${base}/api/v1/seller-notifications?family=BILLING`, {
            headers: { authorization: `Bearer ${currentToken}` },
          })
        ).status,
      ).toBe(200);
      const evidence = {
        task: 'SS-1035',
        status: 'PASS',
        synthetic: true,
        actual: [
          'NestJS controllers',
          'IAM password/JWT/session/RLS',
          'PostgreSQL restricted app and worker',
          'n8n 2.38.7',
          'Mailpit SMTP and inbox',
        ],
        messages: messages.length,
        pdfs,
        delivered: delivered.length,
        replayMessages: 4,
        staffDenied: true,
        expiredSessionRenewed: true,
        crossSellerDenied: true,
        ledgerUnchanged: true,
        ordersUnchanged: true,
        mailpitUrl: `http://127.0.0.1:${mailpitPort}`,
        recordedAt: new Date().toISOString(),
      };
      accepted = true;
      writeFileSync(
        path.join(directory, 'status.json'),
        JSON.stringify(evidence, null, 2),
      );
      if (process.env['SS1035_EDGE_PREVIEW'] === '1') {
        const stop = path.join(directory, 'stop-preview');
        for (let attempt = 0; attempt < 180 && !existsSync(stop); attempt++)
          await delay(1000);
      }
    }, 600000);
  },
);
