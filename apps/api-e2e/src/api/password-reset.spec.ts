import 'dotenv/config';
import * as net from 'node:net';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { fork, ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import axios, { AxiosError } from 'axios';
import { PrismaClient } from '@prisma/client';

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
        process.env['REDIS_URL'] &&
        fs.existsSync(workerDistPath),
    );

    const itWithEnv = hasEnvironment ? it : it.skip;

    itWithEnv(
      'dispatches email to active tenant and verifies password hash and sessions remain unchanged',
      async () => {
        const prisma = new PrismaClient({
          datasources: { db: { url: process.env['DATABASE_URL'] } },
        });

        const tenantId = randomUUID();
        const userId = randomUUID();
        const email = `active-e2e-${userId.slice(0, 8)}@smartchain.vn`;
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

        const smtpServer = net.createServer((socket) => {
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

        const smtpPort = await new Promise<number>((resolve) => {
          smtpServer.listen(0, '127.0.0.1', () => {
            const addr = smtpServer.address() as net.AddressInfo;
            resolve(addr.port);
          });
        });

        // 4. Start worker process pointed to our local SMTP fixture
        let workerProcess: ChildProcess | undefined;
        try {
          workerProcess = fork(workerDistPath, [], {
            env: {
              ...process.env,
              NODE_ENV: 'development',
              SMTP_HOST: '127.0.0.1',
              SMTP_PORT: String(smtpPort),
              SMTP_FROM: 'noreply@smartchain.vn',
              SMTP_SECURE: 'false',
              SMTP_REQUIRE_TLS: 'false',
            },
            stdio: 'pipe',
          });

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
          const timeoutPromise = new Promise((_, reject) =>
            setTimeout(
              () => reject(new Error('SMTP receipt timed out')),
              15_000,
            ),
          );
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
          // Clean up fixture, worker and seeded data
          if (workerProcess) {
            workerProcess.kill('SIGTERM');
          }
          smtpServer.close();
          await prisma.userToken.deleteMany({ where: { tenantId } });
          await prisma.refreshToken.deleteMany({ where: { tenantId } });
          await prisma.user.deleteMany({ where: { id: userId } });
          await prisma.tenant.deleteMany({ where: { id: tenantId } });
          await prisma.$disconnect();
        }
      },
      25_000,
    );
  });
});
