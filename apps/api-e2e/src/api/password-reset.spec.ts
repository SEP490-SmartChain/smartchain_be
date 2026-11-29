import 'dotenv/config';
import * as net from 'node:net';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import { hash as argon2Hash } from 'argon2';
import axios, { AxiosError } from 'axios';
import { PrismaClient } from '@prisma/client';

import { addEventHandler } from 'jest-circus';
import { appendFileSync, mkdirSync } from 'node:fs';

if (process.env['GITHUB_ACTIONS'] === 'true') {
  addEventHandler((event) => {
    if (event.name !== 'test_fn_failure' && event.name !== 'hook_failure')
      return;
    const error = event.error as {
      message?: string;
      stack?: string;
      code?: string;
      response?: { status?: number; data?: { error?: { code?: string } } };
      matcherResult?: { name?: string };
    };
    const message = String(error?.message ?? event.error);
    const stack = String(error?.stack ?? '');
    const reason = message.match(
      /SMTP worker (?:did not shut down cleanly|exited before teardown) \([A-Z0-9]+\)|Exceeded timeout of [0-9]+ ms|SMTP receipt timed out|Request failed with status code [0-9]+/i,
    )?.[0];
    const safeCode = (v: unknown) =>
      typeof v === 'string' && /^[A-Z0-9_.]{1,80}$/.test(v) ? v : undefined;
    mkdirSync('coverage/api-e2e', { recursive: true });
    appendFileSync(
      'coverage/api-e2e/password-reset-failures.jsonl',
      JSON.stringify({
        event: event.name,
        test:
          event.name === 'test_fn_failure' ? event.test.name : event.hook.type,
        reason,
        code: safeCode(error?.response?.data?.error?.code ?? error?.code),
        status: error?.response?.status,
        matcher: error?.matcherResult?.name,
        frames: [
          ...stack.matchAll(
            /(?:seller-freight|password-reset)\.spec\.ts:\d+:\d+/g,
          ),
        ].map((match) => match[0]),
      }) + '\n',
    );
  });
}

interface PasswordResetEnvelope {
  success: boolean;
  data?: {
    messageKey: string;
  };
  error?: {
    code: string;
    message: string;
  };
  meta?: {
    requestId: string;
    timestamp: string;
    path: string;
  };
}

// Temporary runner-only allocation trace for the two Redis sockets surviving SIGTERM.
const redisSocketTrace = `
import { createHook, executionAsyncId } from 'node:async_hooks';
import { mkdirSync, writeFileSync } from 'node:fs';
Error.stackTraceLimit = 40;
const scheduled = new Map();
const sockets = new Map();
createHook({
  init(id, type, parent, resource) {
    if (type === 'TickObject' && String(resource.callback).includes('this.connecting')) {
      scheduled.set(id, new Error().stack);
    }
    if (type === 'TCPWRAP') {
      sockets.set(id, { handle: new WeakRef(resource), stack: scheduled.get(executionAsyncId()) || scheduled.get(parent) || new Error().stack });
    }
  },
  destroy(id) { scheduled.delete(id); sockets.delete(id); }
}).enable();
process.prependOnceListener('SIGTERM', () => {
  setTimeout(() => {
    const frames = [];
    for (const {handle, stack} of sockets.values()) {
      const peer = {};
      if (handle.deref()?.getpeername(peer) === 0 && peer.port === 6379) {
        frames.push(stack.split('\\n').filter(line => line.includes('/packages/') || line.includes('/apps/') || line.includes('ioredis')).slice(0, 22).map(line => line.replace(/.*smartchain_be\\//, '')));
      }
    }
    mkdirSync('coverage/api-e2e', {recursive:true});
    writeFileSync('coverage/api-e2e/redis-socket-origins.json', JSON.stringify(frames));
  }, 2200).unref();
});
`;

async function stopSmtpWorker(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    throw new Error(
      `SMTP worker exited before teardown (${child.exitCode ?? child.signalCode})`,
    );
  }
  const closed = once(child, 'close');
  child.kill('SIGTERM');
  const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {
    const [code, signal] = await closed;
    if (code !== 0) {
      throw new Error(
        `SMTP worker did not shut down cleanly (${signal ?? code})`,
      );
    }
  } finally {
    clearTimeout(deadline);
  }
}

const validOrigin =
  process.env['AUTH_WEB_ORIGIN'] && process.env['AUTH_WEB_ORIGIN'].trim()
    ? process.env['AUTH_WEB_ORIGIN'].trim()
    : 'http://localhost:2324';

describe('POST /api/v1/auth/password-reset-requests (E2E)', () => {
  const endpoint = '/api/v1/auth/password-reset-requests';

  it('returns generic 200 success envelope with Cache-Control: no-store', async () => {
    const res = await axios.post<PasswordResetEnvelope>(
      endpoint,
      { email: 'e2e-user@example.test' },
      {
        headers: {
          'Content-Type': 'application/json',
          Origin: validOrigin,
        },
      },
    );

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.data).toMatchObject({
      success: true,
      data: {
        messageKey: 'auth.passwordResetRequested',
      },
    });
  });

  it('returns 400 when email is malformed', async () => {
    try {
      await axios.post(
        endpoint,
        { email: 'invalid-email-format' },
        {
          headers: {
            'Content-Type': 'application/json',
            Origin: validOrigin,
          },
        },
      );
      fail('Expected 400 error');
    } catch (err) {
      const error = err as AxiosError<PasswordResetEnvelope>;
      expect(error.response?.status).toBe(400);
      expect(error.response?.data).toMatchObject({
        success: false,
        error: {
          code: 'VALIDATION.INVALID_REQUEST',
        },
      });
    }
  });

  it('returns 403 when origin header is not allowed', async () => {
    try {
      await axios.post(
        endpoint,
        { email: 'user@example.test' },
        {
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://evil.unauthorized-origin.com',
          },
        },
      );
      fail('Expected 403 error');
    } catch (err) {
      const error = err as AxiosError<PasswordResetEnvelope>;
      expect(error.response?.status).toBe(403);
    }
  });

  describe('Scenario 4: Full dispatch happy path (HTTP request -> worker -> SMTP fixture -> SENT)', () => {
    const workerDistPath = path.resolve(
      __dirname,
      '../../../../dist/apps/worker/main.cjs',
    );
    const hasEnvironment = Boolean(
      process.env['DATABASE_URL'] &&
        process.env['DIRECT_DATABASE_URL'] &&
        process.env['REDIS_URL'] &&
        fs.existsSync(workerDistPath),
    );

    const itWithEnv = hasEnvironment ? it : it.skip;

    itWithEnv(
      'dispatches email to active tenant and verifies password hash and sessions remain unchanged',
      async () => {
        // Seeding/assertions bypass RLS via the owner connection, matching the
        // integration spec pattern; only the HTTP call under test goes through
        // the app_user-scoped API using the withTenant flow.
        const prisma = new PrismaClient({
          datasources: { db: { url: process.env['DIRECT_DATABASE_URL'] } },
        });

        const tenantId = randomUUID();
        const userId = randomUUID();
        const email = `active-e2e-${userId.slice(0, 8)}@orca.vn`;
        const initialPasswordHash =
          '$argon2id$v=19$m=65536,t=3,p=4$original_e2e_password_hash_1234567890';

        // 1. Seed active tenant and active user
        await prisma.tenant.create({
          data: {
            id: tenantId,
            name: 'E2E Tenant',
            slug: `e2e-${tenantId.slice(0, 8)}`,
            status: 'ACTIVE',
          },
        });

        await prisma.user.create({
          data: {
            id: userId,
            tenantId,
            email,
            passwordHash: initialPasswordHash,
            fullName: 'E2E Active User',
            status: 'ACTIVE',
          },
        });

        // Seed an active session in refreshToken
        const sessionId = randomUUID();
        await prisma.refreshToken.create({
          data: {
            id: sessionId,
            tokenHash: sessionId,
            userId,
            tenantId,
            expiresAt: new Date(Date.now() + 86_400_000),
          },
        });

        // 2. Snapshot user state before dispatch
        const userBefore = await prisma.user.findUniqueOrThrow({
          where: { id: userId },
        });
        const sessionsBefore = await prisma.refreshToken.findMany({
          where: { userId },
        });

        // 3. Start local loopback SMTP server fixture to capture reset email
        let capturedEmail = '';
        let signalEmailReceived!: () => void;
        const emailReceivedPromise = new Promise<void>((resolve) => {
          signalEmailReceived = resolve;
        });

        const sockets = new Set<net.Socket>();
        const smtpServer = net.createServer((socket) => {
          sockets.add(socket);
          socket.once('close', () => sockets.delete(socket));
          // The SMTP client may reset the connection right after QUIT; without
          // this handler, that benign close crashes the whole test process.
          socket.on('error', () => undefined);
          socket.setEncoding('utf8');
          socket.write('220 127.0.0.1 ESMTP TestSmtp\r\n');
          let inData = false;
          socket.on('data', (chunk: string) => {
            if (inData) {
              capturedEmail += chunk;
              if (chunk.includes('\r\n.\r\n') || chunk.endsWith('.\r\n')) {
                inData = false;
                socket.write('250 2.0.0 Ok: queued\r\n');
                signalEmailReceived();
              }
            } else {
              const upper = chunk.toUpperCase();
              if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
                socket.write('250-127.0.0.1\r\n250 HELP\r\n');
              } else if (
                upper.startsWith('MAIL FROM') ||
                upper.startsWith('RCPT TO') ||
                upper.startsWith('RSET')
              ) {
                socket.write('250 2.0.0 Ok\r\n');
              } else if (upper.startsWith('DATA')) {
                inData = true;
                socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
              } else if (upper.startsWith('QUIT')) {
                socket.write('221 Bye\r\n');
                socket.end();
              } else {
                socket.write('250 Ok\r\n');
              }
            }
          });
        });

        smtpServer.on('error', () => undefined);
        const smtpPort = await new Promise<number>((resolve) => {
          smtpServer.listen(0, '127.0.0.1', () => {
            const addr = smtpServer.address() as net.AddressInfo;
            resolve(addr.port);
          });
        });

        // 4. Start worker process pointed to our local SMTP fixture
        let workerProcess: ChildProcess | undefined;
        let receiptTimer: NodeJS.Timeout | undefined;
        // The worker must connect as `orca_worker_app` (WORKER_DATABASE_URL is mandatory, no fallback
        // to the API role). The migration creates that role NOLOGIN, so unless the environment already
        // provides a URL, enable login for this disposable test database and restore it afterwards.
        const workerUrl = new URL(String(process.env['DIRECT_DATABASE_URL']));
        const workerPassword = `worker-${randomUUID()}`;
        const enabledWorkerLogin = !process.env['WORKER_DATABASE_URL'];
        try {
          if (enabledWorkerLogin) {
            await prisma.$executeRawUnsafe(
              `ALTER ROLE orca_worker_app WITH LOGIN PASSWORD '${workerPassword}'`,
            );
            workerUrl.username = 'orca_worker_app';
            workerUrl.password = workerPassword;
          }
          const diagnosticArgs =
            process.env['GITHUB_ACTIONS'] === 'true'
              ? [
                  '--enable-source-maps',
                  '--import',
                  'data:text/javascript,' +
                    encodeURIComponent(redisSocketTrace),
                ]
              : [];
          const child = spawn(
            process.execPath,
            [...diagnosticArgs, workerDistPath],
            {
              env: {
                ...process.env,
                WORKER_DATABASE_URL:
                  process.env['WORKER_DATABASE_URL'] ?? workerUrl.toString(),
                NODE_ENV: 'development',
                SMTP_HOST: '127.0.0.1',
                SMTP_PORT: String(smtpPort),
                SMTP_FROM: 'noreply@orca.vn',
                SMTP_SECURE: 'false',
                SMTP_REQUIRE_TLS: 'false',
              },
              stdio: 'ignore',
            },
          );
          await once(child, 'spawn');
          workerProcess = child;

          // Wait brief moment for worker to subscribe to BullMQ queue
          await new Promise((resolve) => setTimeout(resolve, 2000));

          // 5. Send HTTP request
          const res = await axios.post<PasswordResetEnvelope>(
            endpoint,
            { email },
            {
              headers: {
                'Content-Type': 'application/json',
                Origin: validOrigin,
              },
            },
          );

          expect(res.status).toBe(200);
          expect(res.data.success).toBe(true);

          // Wait for worker to deliver and SMTP fixture to receive link (with deadline)
          const timeoutPromise = new Promise<never>((_, reject) => {
            receiptTimer = setTimeout(
              () => reject(new Error('SMTP receipt timed out')),
              15_000,
            );
          });
          await Promise.race([emailReceivedPromise, timeoutPromise]);

          expect(capturedEmail).toContain('token=');

          // A hashed PASSWORD_RESET token is persisted for the tenant.
          const resetToken = await prisma.userToken.findFirst({
            where: { tenantId, type: 'PASSWORD_RESET' },
          });
          expect(resetToken).not.toBeNull();
          expect(resetToken?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
          expect(capturedEmail).not.toContain(resetToken?.tokenHash ?? 'n/a');

          // 6. Invariant: password hash and sessions MUST NOT CHANGE
          const userAfter = await prisma.user.findUniqueOrThrow({
            where: { id: userId },
          });
          expect(userAfter.passwordHash).toBe(userBefore.passwordHash);
          expect(userAfter.updatedAt).toEqual(userBefore.updatedAt);

          const sessionsAfter = await prisma.refreshToken.findMany({
            where: { userId },
          });
          expect(sessionsAfter).toHaveLength(sessionsBefore.length);
          const firstSession = sessionsAfter[0];
          const initialFirstSession = sessionsBefore[0];
          expect(firstSession?.id).toBe(initialFirstSession?.id);
        } finally {
          clearTimeout(receiptTimer);
          try {
            if (workerProcess) await stopSmtpWorker(workerProcess);
          } finally {
            const closed = new Promise<void>((resolve, reject) => {
              smtpServer.close((error) => (error ? reject(error) : resolve()));
            });
            for (const socket of sockets) socket.destroy();
            try {
              await closed;
            } finally {
              try {
                if (enabledWorkerLogin) {
                  await prisma.$executeRawUnsafe(
                    'ALTER ROLE orca_worker_app WITH NOLOGIN PASSWORD NULL',
                  );
                }
                await prisma.userToken.deleteMany({ where: { tenantId } });
                await prisma.refreshToken.deleteMany({ where: { tenantId } });
                await prisma.user.deleteMany({ where: { id: userId } });
                await prisma.tenant.deleteMany({ where: { id: tenantId } });
              } finally {
                await prisma.$disconnect();
              }
            }
          }
        }
      },
      25_000,
    );
  });
});

describe('POST /api/v1/auth/reset-password (E2E)', () => {
  const endpoint = '/api/v1/auth/reset-password';
  const validNewPassword = 'NewPassw0rd!';

  it('returns 400 when the request body is malformed', async () => {
    try {
      await axios.post(
        endpoint,
        { token: 'too-short' },
        {
          headers: {
            'Content-Type': 'application/json',
            Origin: validOrigin,
          },
        },
      );
      fail('Expected 400 error');
    } catch (err) {
      const error = err as AxiosError<PasswordResetEnvelope>;
      expect(error.response?.status).toBe(400);
      expect(error.response?.data).toMatchObject({
        success: false,
        error: { code: 'VALIDATION.INVALID_REQUEST' },
      });
    }
  });

  it('returns 400 when confirmNewPassword does not match newPassword', async () => {
    try {
      await axios.post(
        endpoint,
        {
          token: `${randomUUID()}.mac-value`,
          newPassword: validNewPassword,
          confirmNewPassword: 'Different1!',
        },
        {
          headers: {
            'Content-Type': 'application/json',
            Origin: validOrigin,
          },
        },
      );
      fail('Expected 400 error');
    } catch (err) {
      const error = err as AxiosError<PasswordResetEnvelope>;
      expect(error.response?.status).toBe(400);
      expect(error.response?.data).toMatchObject({
        success: false,
        error: { code: 'AUTH.PASSWORD_RESET_CONFIRMATION_MISMATCH' },
      });
    }
  });

  it('returns 403 when origin header is not allowed', async () => {
    try {
      await axios.post(
        endpoint,
        {
          token: `${randomUUID()}.mac-value`,
          newPassword: validNewPassword,
          confirmNewPassword: validNewPassword,
        },
        {
          headers: {
            'Content-Type': 'application/json',
            Origin: 'https://evil.unauthorized-origin.com',
          },
        },
      );
      fail('Expected 403 error');
    } catch (err) {
      const error = err as AxiosError<PasswordResetEnvelope>;
      expect(error.response?.status).toBe(403);
    }
  });

  it('returns AUTH.PASSWORD_RESET_TOKEN_INVALID for an unknown token', async () => {
    try {
      await axios.post(
        endpoint,
        {
          token: `${randomUUID()}.unknown-mac`,
          newPassword: validNewPassword,
          confirmNewPassword: validNewPassword,
        },
        {
          headers: {
            'Content-Type': 'application/json',
            Origin: validOrigin,
          },
        },
      );
      fail('Expected 400 error');
    } catch (err) {
      const error = err as AxiosError<PasswordResetEnvelope>;
      expect(error.response?.status).toBe(400);
      expect(error.response?.data).toMatchObject({
        success: false,
        error: { code: 'AUTH.PASSWORD_RESET_TOKEN_INVALID' },
      });
    }
  });

  describe('Scenario: consumes a valid token end-to-end', () => {
    const hasEnvironment = Boolean(process.env['DATABASE_URL']);
    const itWithEnv = hasEnvironment ? it : it.skip;

    itWithEnv(
      'updates the password, invalidates other tokens and revokes sessions; rejects replay',
      async () => {
        // Seeding/assertions bypass RLS via the owner connection, matching the
        // integration spec pattern; only the HTTP call under test goes through
        // the app_user-scoped API using the withTenant flow.
        const prisma = new PrismaClient({
          datasources: { db: { url: process.env['DIRECT_DATABASE_URL'] } },
        });

        const tenantId = randomUUID();
        const userId = randomUUID();
        const email = `confirm-e2e-${userId.slice(0, 8)}@orca.vn`;
        const rawToken = `${randomUUID()}.e2e-mac-value`;
        const tokenHash = createHash('sha256').update(rawToken).digest('hex');
        const otherTokenHash = createHash('sha256')
          .update(`${randomUUID()}.other-mac-value`)
          .digest('hex');
        const primaryTokenId = randomUUID();
        const otherTokenId = randomUUID();
        const sessionId = randomUUID();

        try {
          await prisma.tenant.create({
            data: {
              id: tenantId,
              name: 'E2E Confirm Tenant',
              slug: `e2e-confirm-${tenantId.slice(0, 8)}`,
              status: 'ACTIVE',
            },
          });
          const currentPasswordHash = await argon2Hash('OldPassw0rd!');
          await prisma.user.create({
            data: {
              id: userId,
              tenantId,
              email,
              passwordHash: currentPasswordHash,
              fullName: 'E2E Confirm User',
              status: 'ACTIVE',
            },
          });
          await prisma.refreshToken.create({
            data: {
              id: sessionId,
              tokenHash: sessionId,
              userId,
              tenantId,
              expiresAt: new Date(Date.now() + 86_400_000),
            },
          });
          await prisma.userToken.create({
            data: {
              id: primaryTokenId,
              tenantId,
              userId,
              type: 'PASSWORD_RESET',
              tokenHash,
              expiresAt: new Date(Date.now() + 900_000),
            },
          });
          await prisma.userToken.create({
            data: {
              id: otherTokenId,
              tenantId,
              userId,
              type: 'PASSWORD_RESET',
              tokenHash: otherTokenHash,
              expiresAt: new Date(Date.now() + 900_000),
            },
          });

          const verifyBefore = await axios.get(
            `/api/v1/auth/verify-reset-token?token=${encodeURIComponent(rawToken)}`,
            { headers: { Origin: validOrigin } },
          );
          expect(verifyBefore.status).toBe(200);
          expect(verifyBefore.data).toMatchObject({
            success: true,
            data: { valid: true },
          });

          try {
            await axios.post(
              endpoint,
              {
                token: rawToken,
                newPassword: 'OldPassw0rd!',
                confirmNewPassword: 'OldPassw0rd!',
              },
              {
                headers: {
                  'Content-Type': 'application/json',
                  Origin: validOrigin,
                },
              },
            );
            fail('Expected reuse of the current password to be rejected');
          } catch (err) {
            const error = err as AxiosError<PasswordResetEnvelope>;
            expect(error.response?.status).toBe(400);
            expect(error.response?.data).toMatchObject({
              success: false,
              error: { code: 'AUTH.PASSWORD_RESET_SAME_AS_CURRENT' },
            });
          }
          expect(
            (
              await prisma.userToken.findUniqueOrThrow({
                where: { id: primaryTokenId },
              })
            ).usedAt,
          ).toBeNull();

          const res = await axios.post<PasswordResetEnvelope>(
            endpoint,
            {
              token: rawToken,
              newPassword: validNewPassword,
              confirmNewPassword: validNewPassword,
            },
            {
              headers: {
                'Content-Type': 'application/json',
                Origin: validOrigin,
              },
            },
          );
          expect(res.status).toBe(200);
          expect(res.data).toMatchObject({
            success: true,
            data: { messageKey: 'auth.passwordResetConfirmed' },
          });

          const userAfter = await prisma.user.findUniqueOrThrow({
            where: { id: userId },
          });
          expect(userAfter.passwordHash).not.toBe(currentPasswordHash);

          const primaryAfter = await prisma.userToken.findUniqueOrThrow({
            where: { id: primaryTokenId },
          });
          expect(primaryAfter.usedAt).not.toBeNull();

          const otherAfter = await prisma.userToken.findUniqueOrThrow({
            where: { id: otherTokenId },
          });
          expect(otherAfter.usedAt).not.toBeNull();

          const sessionAfter = await prisma.refreshToken.findUniqueOrThrow({
            where: { id: sessionId },
          });
          expect(sessionAfter.revokedAt).not.toBeNull();

          const verifyAfter = await axios.get(
            `/api/v1/auth/verify-reset-token?token=${encodeURIComponent(rawToken)}`,
            { headers: { Origin: validOrigin } },
          );
          expect(verifyAfter.data).toMatchObject({
            success: true,
            data: { valid: false },
          });

          try {
            await axios.post(
              endpoint,
              {
                token: rawToken,
                newPassword: validNewPassword,
                confirmNewPassword: validNewPassword,
              },
              {
                headers: {
                  'Content-Type': 'application/json',
                  Origin: validOrigin,
                },
              },
            );
            fail('Expected replay of an already-used token to be rejected');
          } catch (err) {
            const error = err as AxiosError<PasswordResetEnvelope>;
            expect(error.response?.status).toBe(400);
            expect(error.response?.data).toMatchObject({
              success: false,
              error: { code: 'AUTH.PASSWORD_RESET_TOKEN_INVALID' },
            });
          }
        } finally {
          await prisma.userToken.deleteMany({ where: { tenantId } });
          await prisma.refreshToken.deleteMany({ where: { tenantId } });
          await prisma.user.deleteMany({ where: { id: userId } });
          await prisma.tenant.deleteMany({ where: { id: tenantId } });
          await prisma.$disconnect();
        }
      },
      15_000,
    );
  });

  describe('Scenario: Super Admin (platform account) consumes a valid token end-to-end', () => {
    const hasEnvironment = Boolean(process.env['DATABASE_URL']);
    const itWithEnv = hasEnvironment ? it : it.skip;

    itWithEnv(
      'updates the platform account password and revokes its sessions; rejects replay',
      async () => {
        const prisma = new PrismaClient({
          datasources: { db: { url: process.env['DIRECT_DATABASE_URL'] } },
        });

        const platformUserId = randomUUID();
        const email = `confirm-e2e-admin-${platformUserId.slice(0, 8)}@orca.vn`;
        const rawToken = `${randomUUID()}.e2e-admin-mac-value`;
        const tokenHash = createHash('sha256').update(rawToken).digest('hex');
        const primaryTokenId = randomUUID();
        const sessionId = randomUUID();

        try {
          const currentPasswordHash = await argon2Hash('OldPassw0rd!');
          await prisma.platformUser.create({
            data: {
              id: platformUserId,
              email,
              passwordHash: currentPasswordHash,
              fullName: 'E2E Confirm Admin',
              status: 'ACTIVE',
            },
          });
          await prisma.refreshToken.create({
            data: {
              id: sessionId,
              tokenHash: sessionId,
              platformUserId,
              expiresAt: new Date(Date.now() + 86_400_000),
            },
          });
          await prisma.userToken.create({
            data: {
              id: primaryTokenId,
              platformUserId,
              type: 'PASSWORD_RESET',
              tokenHash,
              expiresAt: new Date(Date.now() + 900_000),
            },
          });

          const verifyBefore = await axios.get(
            `/api/v1/auth/verify-reset-token?token=${encodeURIComponent(rawToken)}`,
            { headers: { Origin: validOrigin } },
          );
          expect(verifyBefore.status).toBe(200);
          expect(verifyBefore.data).toMatchObject({
            success: true,
            data: { valid: true },
          });

          const res = await axios.post<PasswordResetEnvelope>(
            endpoint,
            {
              token: rawToken,
              newPassword: validNewPassword,
              confirmNewPassword: validNewPassword,
            },
            {
              headers: {
                'Content-Type': 'application/json',
                Origin: validOrigin,
              },
            },
          );
          expect(res.status).toBe(200);
          expect(res.data).toMatchObject({
            success: true,
            data: { messageKey: 'auth.passwordResetConfirmed' },
          });

          const adminAfter = await prisma.platformUser.findUniqueOrThrow({
            where: { id: platformUserId },
          });
          expect(adminAfter.passwordHash).not.toBe(currentPasswordHash);

          const sessionAfter = await prisma.refreshToken.findUniqueOrThrow({
            where: { id: sessionId },
          });
          expect(sessionAfter.revokedAt).not.toBeNull();

          try {
            await axios.post(
              endpoint,
              {
                token: rawToken,
                newPassword: validNewPassword,
                confirmNewPassword: validNewPassword,
              },
              {
                headers: {
                  'Content-Type': 'application/json',
                  Origin: validOrigin,
                },
              },
            );
            fail('Expected replay of an already-used token to be rejected');
          } catch (err) {
            const error = err as AxiosError<PasswordResetEnvelope>;
            expect(error.response?.status).toBe(400);
            expect(error.response?.data).toMatchObject({
              success: false,
              error: { code: 'AUTH.PASSWORD_RESET_TOKEN_INVALID' },
            });
          }
        } finally {
          await prisma.userToken.deleteMany({ where: { platformUserId } });
          await prisma.refreshToken.deleteMany({ where: { platformUserId } });
          await prisma.platformUser.deleteMany({
            where: { id: platformUserId },
          });
          await prisma.$disconnect();
        }
      },
      15_000,
    );
  });
});
