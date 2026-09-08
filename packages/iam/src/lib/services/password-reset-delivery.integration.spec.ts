import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import * as net from 'node:net';

import { AuthClock } from '../adapters/auth-clock';
import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import {
  SmtpPasswordResetMailer,
  createSmtpTransporter,
} from '../adapters/smtp-password-reset-mailer';
import type { PasswordResetConfig } from '../config/password-reset.config';
import type {
  ResetCommand,
  ResetPreparation,
  ResetPrepared,
  ResetRecipient,
} from '../domain/password-reset.types';
import { PasswordResetRepository } from '../repositories/password-reset.repository';
import { PasswordResetDeliveryService } from './password-reset-delivery.service';

interface CapturedEmail {
  from: string;
  to: string[];
  data: string;
}

class TestSmtpServer {
  private server: net.Server;
  public port = 0;
  public capturedEmails: CapturedEmail[] = [];

  constructor() {
    this.server = net.createServer((socket) => {
      socket.setEncoding('utf8');
      let state = 'COMMAND';
      let mailFrom = '';
      const rcptTo: string[] = [];
      let dataBuffer = '';

      socket.write('220 127.0.0.1 ESMTP TestSmtpServer\r\n');

      let incoming = '';
      socket.on('data', (chunk) => {
        incoming += chunk;
        let lineEnd: number;
        while ((lineEnd = incoming.indexOf('\r\n')) !== -1) {
          const line = incoming.slice(0, lineEnd);
          incoming = incoming.slice(lineEnd + 2);

          if (state === 'DATA') {
            if (line === '.') {
              state = 'COMMAND';
              this.capturedEmails.push({
                from: mailFrom,
                to: [...rcptTo],
                data: dataBuffer,
              });
              socket.write('250 2.0.0 Ok: message queued\r\n');
            } else {
              const unescaped = line.startsWith('..') ? line.slice(1) : line;
              dataBuffer += unescaped + '\r\n';
            }
          } else {
            const upper = line.toUpperCase();
            if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
              socket.write('250-127.0.0.1\r\n250 HELP\r\n');
            } else if (upper.startsWith('MAIL FROM:')) {
              mailFrom = line.slice(10).trim();
              rcptTo.length = 0;
              dataBuffer = '';
              socket.write('250 2.1.0 Ok\r\n');
            } else if (upper.startsWith('RCPT TO:')) {
              rcptTo.push(line.slice(8).trim());
              socket.write('250 2.1.5 Ok\r\n');
            } else if (upper === 'DATA') {
              state = 'DATA';
              socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
            } else if (upper === 'QUIT') {
              socket.write('221 2.0.0 Bye\r\n');
              socket.end();
            } else if (upper === 'RSET') {
              mailFrom = '';
              rcptTo.length = 0;
              dataBuffer = '';
              state = 'COMMAND';
              socket.write('250 2.0.0 Ok\r\n');
            } else {
              socket.write('250 2.0.0 Ok\r\n');
            }
          }
        }
      });
    });
  }

  async listen(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.server.listen(0, '127.0.0.1', () => {
        const addr = this.server.address() as net.AddressInfo;
        this.port = addr.port;
        resolve(this.port);
      });
      this.server.on('error', reject);
    });
  }

  async close(): Promise<void> {
    return new Promise((resolve) => {
      this.server.close(() => resolve());
    });
  }
}

describe('PasswordResetDeliveryService with loopback SMTP', () => {
  let smtpServer: TestSmtpServer;
  let service: PasswordResetDeliveryService;
  let mockRepo: jest.Mocked<PasswordResetRepository>;
  let crypto: PasswordResetCrypto;
  let clock: AuthClock;
  let config: PasswordResetConfig;
  let capturedTokenHash: string | null = null;

  const now = new Date('2026-09-08T14:00:00.000Z');
  const targetUser = {
    userId: '11111111-1111-4111-8111-111111111111',
    tenantId: '22222222-2222-4222-8222-222222222222',
    email: 'recipient@customer-corp.vn',
  };

  beforeAll(async () => {
    smtpServer = new TestSmtpServer();
    const port = await smtpServer.listen();

    config = {
      secret: 'd'.repeat(64),
      webOrigin: 'https://portal.smartchain.vn',
      smtp: {
        host: '127.0.0.1',
        port,
        from: 'SmartChain Support <noreply@smartchain.vn>',
        secure: false,
        requireTls: false,
      },
    };

    crypto = new PasswordResetCrypto(config);
    clock = { now: () => new Date(now) } as unknown as AuthClock;

    const transporter = createSmtpTransporter(config.smtp);
    const mailer = new SmtpPasswordResetMailer(config, transporter);

    mockRepo = {
      findTarget: jest.fn(),
      prepare: jest.fn(
        async (input: ResetPreparation): Promise<ResetPrepared> => {
          capturedTokenHash = input.tokenHash;
          return {
            outcome: 'ready',
            recipient: targetUser,
          };
        },
      ),
      loadReadyRecipient: jest.fn(
        async (): Promise<ResetRecipient | null> => targetUser,
      ),
      markPublished: jest.fn().mockResolvedValue(undefined),
      recordFailure: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<PasswordResetRepository>;

    service = new PasswordResetDeliveryService(mockRepo, crypto, clock, mailer);
  });

  afterAll(async () => {
    await smtpServer.close();
  });

  it('delivers email via SMTP loopback and verifies cryptographic token binding', async () => {
    const deliveryId = randomUUID();
    const command: ResetCommand = {
      version: 1,
      deliveryId,
      requestId: 'integration-req-loopback',
      requestedAt: new Date(now.getTime() - 60_000).toISOString(),
      selectorDigest: crypto.emailDigest(targetUser.email),
      target: { userId: targetUser.userId, tenantId: targetUser.tenantId },
    };

    await service.deliver(command);

    expect(smtpServer.capturedEmails.length).toBe(1);
    const email = smtpServer.capturedEmails[0];
    if (!email) {
      throw new Error('Expected captured email');
    }

    expect(email.to).toContain(`<${targetUser.email}>`);
    expect(email.from).toBe(`<noreply@smartchain.vn>`);

    // Verify subject
    expect(email.data).toMatch(/Subject:.*SmartChain/i);

    // Verify headers
    expect(email.data).toContain(`X-Request-ID: ${command.requestId}`);
    expect(email.data).toContain(`X-Delivery-ID: ${command.deliveryId}`);
    expect(email.data).toContain(`password-reset.${deliveryId}@smartchain.vn`);

    // Unfold MIME quoted-printable line continuations and unescape =3D / &#x3D;
    const unfoldedData = email.data
      .replace(/=\r?\n/g, '')
      .replace(/=3D/g, '=')
      .replace(/&#x3D;/g, '=');
    const match = unfoldedData.match(/token=([a-zA-Z0-9._-]+)/);
    expect(match).not.toBeNull();
    const rawToken = match?.[1] ?? '';
    expect(rawToken).toBeTruthy();

    // Verify SHA-256 of extracted token matches the tokenHash stored in repository
    const calculatedHash = createHash('sha256').update(rawToken).digest('hex');
    expect(calculatedHash).toBe(capturedTokenHash);

    // Verify token does not leak plain user or tenant IDs
    expect(rawToken).not.toContain(targetUser.userId);
    expect(rawToken).not.toContain(targetUser.tenantId);

    // Verify repository marked as published
    expect(mockRepo.markPublished).toHaveBeenCalledWith(
      command.target,
      deliveryId,
      expect.any(Date),
    );
  });
});
