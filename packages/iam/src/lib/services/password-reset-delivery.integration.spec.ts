import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import * as net from 'node:net';
import * as tls from 'node:tls';

import { ConfigService } from '@nestjs/config';

import { PasswordResetCrypto } from '../adapters/password-reset-crypto';
import { SmtpEmailTransport } from '../adapters/smtp-email-transport';
import { SmtpPasswordResetMailer } from '../adapters/smtp-password-reset-mailer';
import type { PasswordResetConfig } from '../config/password-reset.config';
import type {
  ResetCommand,
  ResetRecipient,
} from '../domain/password-reset.types';
import { PasswordResetRepository } from '../repositories/password-reset.repository';
import { PasswordResetDeliveryService } from './password-reset-delivery.service';

const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIDJTCCAg2gAwIBAgIUYMmkk6Bad/sV16OZug54ONzaJZQwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJMTI3LjAuMC4xMB4XDTI2MDkwOTA2MTI1OVoXDTM2MDkw
NjA2MTI1OVowFDESMBAGA1UEAwwJMTI3LjAuMC4xMIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEAshrBwFHsUfkdFUFZAFx8HvY/BkKuZuA/5HIOsEvQC+08
1oEyzBr6mFaYsLG6VhEShtqggU+6hCHl2qIDjGsQhjMXYUcHUzycjdZCGc1BqvsH
3119sQ9rlAECIX/rYXkG2aoZL7OVDU5heqKGQDykIgFYzI2pugUFEUrc4e9an8lG
6GQZE8mftqI8yMuvxwOYvxZwQplVN+O4sjke98+feSbYEPObuvY/TQSl/bBCkOKS
kwlPnU5OD7mqo8FFCUWLP3kwJOo+SmFkiyOjPZl+71IGaGMb2MBe4MMH3l/+6aCP
QEAjmQjWUKML/d9arGZcE8ITJm3E94LzIh+J2jBF9QIDAQABo28wbTAdBgNVHQ4E
FgQUNVgQwqM3SgGCz6p0tecVTc8MxTEwHwYDVR0jBBgwFoAUNVgQwqM3SgGCz6p0
tecVTc8MxTEwDwYDVR0TAQH/BAUwAwEB/zAaBgNVHREEEzARhwR/AAABgglsb2Nh
bGhvc3QwDQYJKoZIhvcNAQELBQADggEBAETXqehURc/04KGcDwk3a+nm6lfnzmZw
DOrAMMgdInw3/xauMRV15i3qupS0L2XiuyUjZ3F0u9SuUcxV/0rTTbmVpnBv50FW
BxGs0B6ZgJNw36iF4s54yBXnKBPmgho/D1g6ZHXQCNTrluNCJeQYsGwFrKDAqD8j
DXC9n7Ji23j9OwCgRv74eWOBwex5xcur3HUZxlt2F9VRwYeVycTEvCEhS+VmJHVX
lVKBqMY81NUji07o4pQSziRQ0UXoNkRrlvMI32SFK3D1Ic36Ar1HZX2s8cLVdx32
orBq8ncsUK8UsBMXHxJSzSk2Wi75i7GLfNFXMfGAdtjgE3ukNjsoM8c=
-----END CERTIFICATE-----`;

const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQCyGsHAUexR+R0V
QVkAXHwe9j8GQq5m4D/kcg6wS9AL7TzWgTLMGvqYVpiwsbpWERKG2qCBT7qEIeXa
ogOMaxCGMxdhRwdTPJyN1kIZzUGq+wffXX2xD2uUAQIhf+theQbZqhkvs5UNTmF6
ooZAPKQiAVjMjam6BQURStzh71qfyUboZBkTyZ+2ojzIy6/HA5i/FnBCmVU347iy
OR73z595JtgQ85u69j9NBKX9sEKQ4pKTCU+dTk4PuaqjwUUJRYs/eTAk6j5KYWSL
I6M9mX7vUgZoYxvYwF7gwwfeX/7poI9AQCOZCNZQowv931qsZlwTwhMmbcT3gvMi
H4naMEX1AgMBAAECggEAAcIf3Y0xfxGthtMxVL6U/x1BPAeWfy+BkfjKSlVFRYjf
C+MUpE0z4iMguMXYaBcdDrXD1eL6nWlUQpdM36sC68A/X9d6rAiyJvhRiL2tA0od
JshegEv9rOVhpwEDSuAOAEIco4rrUslOTw6hsqqmmCtZPBO99DcueKA7lANv6pnm
4MGQZtMh2rNpJdCFFDMCVAd4NcHOL+ooYNUwgcub/flJFdrjjHspWyy7YX2N/M7U
gEMri41uYNzjBcN4K8OODvjIx+oXz1rPqVd7PSmOgXMRIttbX+RPGmVQu/+Lc2MD
MzR51aH4dcamRVODyu0gB5ltitZzZUrHYfUXwwR9oQKBgQDZ8voeNl3T/fVUGmfD
VKhL1tGagcSIivbnEScsm+re+zHhOiC3Bt7UM0dSJxjlUMjQDr+uhUGET0QgLvuZ
kZwCTG+xL73T3gI/sI+T4qG3gUyckRR6l3RJv6mgdevN24VQIPl5oXyHJybc5+Oq
ql6CcXA+EaycUkM0kymyB0JiSQKBgQDRMvbG4MVYQElCaOIvbS2W4gSkNFyJhZ32
033UsIV6n3qtlYxNzlIK0bE8zR7kB/zA5cDNhN6FlG9BZSVyy0HwaDfjLpiLFkPW
DfWPsbN1he47k9kGDZbd2hu5+r4BNLLz276Jepe/PNRmfValJncNLjTkaD5+m68O
lq+GRZMGTQKBgCaZoPCu4klEZinCD3SJztC3uCGsL/ma2wWrhQuihaN+S6Q/HkIs
JlTgzBXhtMgQWbB3nD01fpgHTeKBT7AwGLhTf0ibUvxuCmnrRFKFxexxKvdjvoPD
xSW2mz0/BUdNRLwfSu/eyOZK6dgf/bNhPyHNI3rquG5rJ1ntYmoUXQ55AoGAZntJ
6wlng6ESgmbxDvy0DasxTOOdxXzgcm8OwGetK/H+XhTZw6/j/wrUgY2WqWzERBcJ
SWTiwZuCmQ2ct8ycw9G6Nx+3eMNyfeUeu8L4wATZPPRjp5R2qL3VQVl1RQ/07oNi
puSYfAWno4GZNZRPU/Sj0pTCsLFBo6rr16IzsS0CgYBusTG0pDhA8GZh3Xt7drjG
8qzqtmY7eA++J3Zc0HVFpjyFTUK2jfjI6YulfOsxCjlGVlwWm1IxPHXfqV2FI9Tf
eQvk0QBI0lez4IEFnVXX8u8N6SBS4kx+LG8Yx2lmd2BChXaKZ8E8BmQC5wImVv4v
DiBlAIAsMMG64L0RAtAQIQ==
-----END PRIVATE KEY-----`;

interface CapturedEmail {
  from: string;
  to: string[];
  data: string;
}

interface ServerOptions {
  tlsMode?: 'none' | 'implicit' | 'starttls';
  hangGreeting?: boolean;
  hangData?: boolean;
  supportStartTls?: boolean;
}

class FlexibleTestSmtpServer {
  private server: net.Server;
  public port = 0;
  public capturedEmails: CapturedEmail[] = [];
  public activeSockets = new Set<net.Socket>();

  constructor(private readonly options: ServerOptions = {}) {
    const connectionHandler = (socket: net.Socket) => {
      this.activeSockets.add(socket);
      socket.on('close', () => this.activeSockets.delete(socket));

      if (this.options.hangGreeting) {
        // Deliberately do not send 220 greeting to simulate greeting hang
        return;
      }

      this.setupSmtpProtocol(socket);
    };

    if (this.options.tlsMode === 'implicit') {
      this.server = tls.createServer(
        { key: TEST_KEY, cert: TEST_CERT },
        connectionHandler,
      );
    } else {
      this.server = net.createServer(connectionHandler);
    }
  }

  private setupSmtpProtocol(socket: net.Socket, sendGreeting = true) {
    socket.setEncoding('utf8');
    let state = 'COMMAND';
    let mailFrom = '';
    const rcptTo: string[] = [];
    let dataBuffer = '';

    if (sendGreeting) {
      socket.write('220 127.0.0.1 ESMTP TestSmtpServer\r\n');
    }

    let incoming = '';
    const onData = (chunk: string) => {
      incoming += chunk;
      let lineEnd: number;
      while ((lineEnd = incoming.indexOf('\r\n')) !== -1) {
        const line = incoming.slice(0, lineEnd);
        incoming = incoming.slice(lineEnd + 2);

        if (state === 'DATA') {
          if (line === '.') {
            if (this.options.hangData) {
              // Simulate DATA hang: do not send 250 Ok
              return;
            }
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
            if (this.options.tlsMode === 'starttls') {
              socket.write('250-127.0.0.1\r\n250-STARTTLS\r\n250 HELP\r\n');
            } else {
              socket.write('250-127.0.0.1\r\n250 HELP\r\n');
            }
          } else if (upper === 'STARTTLS') {
            if (this.options.supportStartTls === false) {
              socket.write('502 5.5.1 Command not implemented\r\n');
              return;
            }
            socket.write('220 2.0.0 Ready to start TLS\r\n');
            // Remove plain socket listener and upgrade to TLSSocket
            socket.removeListener('data', onData);
            const tlsSocket = new tls.TLSSocket(socket, {
              isServer: true,
              key: TEST_KEY,
              cert: TEST_CERT,
            });
            this.activeSockets.add(tlsSocket);
            tlsSocket.on('close', () => this.activeSockets.delete(tlsSocket));
            this.setupSmtpProtocol(tlsSocket, false);
            return;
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
    };

    socket.on('data', onData);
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
    for (const sock of this.activeSockets) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    this.activeSockets.clear();
    return new Promise((resolve) => {
      this.server.close(() => resolve());
    });
  }
}

describe('PasswordResetDeliveryService with real socket SMTP/TLS integration', () => {
  let activeServers: FlexibleTestSmtpServer[] = [];
  let crypto: PasswordResetCrypto;
  let mockRepo: jest.Mocked<PasswordResetRepository>;

  const now = new Date('2026-09-08T14:00:00.000Z');
  const targetUser: ResetRecipient = {
    userId: '11111111-1111-4111-8111-111111111111',
    tenantId: '22222222-2222-4222-8222-222222222222',
    email: 'recipient@customer-corp.vn',
  };

  const testConfig: PasswordResetConfig = {
    secret: 'd'.repeat(64),
    webOrigin: 'https://portal.smartchain.vn',
  };

  beforeAll(() => {
    crypto = new PasswordResetCrypto(testConfig);
  });

  beforeEach(() => {
    mockRepo = {
      findTarget: jest.fn(),
      prepare: jest.fn(),
      claim: jest.fn(),
      loadReadyRecipient: jest.fn().mockResolvedValue({
        status: 'ready',
        recipient: targetUser,
        leaseRemainingMs: 120_000,
        tokenRemainingMs: 900_000,
      }),
      markSent: jest.fn().mockResolvedValue(true),
      markSuppressed: jest.fn().mockResolvedValue(true),
      recordFailure: jest.fn().mockResolvedValue(true),
      getDeliveryState: jest.fn(),
    } as unknown as jest.Mocked<PasswordResetRepository>;
  });

  afterEach(async () => {
    for (const s of activeServers) {
      await s.close();
    }
    activeServers = [];
  });

  function createDeliveryService(
    port: number,
    options: { secure?: boolean; requireTls?: boolean; ca?: string | Buffer },
  ) {
    const configService = new ConfigService({
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: port,
      SMTP_FROM: 'SmartChain Support <noreply@smartchain.vn>',
      SMTP_SECURE: options.secure ?? false,
      SMTP_REQUIRE_TLS: options.requireTls ?? false,
    });
    const transport = new SmtpEmailTransport(configService);
    if (options.ca) {
      transport.setTestCa(options.ca);
    }
    const mailer = new SmtpPasswordResetMailer(transport);
    return {
      service: new PasswordResetDeliveryService(mockRepo, crypto, mailer),
      transport,
      mailer,
    };
  }

  function buildCommand(
    deliveryId = randomUUID(),
  ): ResetCommand & { readonly target: ResetRecipient } {
    return {
      version: 1,
      deliveryId,
      requestId: `req-${deliveryId.slice(0, 8)}`,
      requestedAt: new Date(now.getTime() - 60_000).toISOString(),
      selectorDigest: crypto.emailDigest(targetUser.email),
      target: targetUser,
    };
  }

  it('Scenario 1 (Plain TCP): delivers email and binds token correctly', async () => {
    const server = new FlexibleTestSmtpServer({ tlsMode: 'none' });
    activeServers.push(server);
    const port = await server.listen();

    const { service } = createDeliveryService(port, {
      secure: false,
      requireTls: false,
    });
    const command = buildCommand();
    const token = crypto.issue(command);
    const expiresAt = new Date(now.getTime() + 900_000);

    const outcome = await service.deliver(
      command,
      token,
      expiresAt,
      randomUUID(),
    );
    expect(outcome).toEqual({ outcome: 'sent' });

    expect(server.capturedEmails).toHaveLength(1);
    const email = server.capturedEmails[0];
    expect(email?.to).toContain(`<${targetUser.email}>`);
    expect(email?.data).toContain(`X-Delivery-ID: ${command.deliveryId}`);
  });

  it('Scenario 2 (Implicit TLS): handshakes successfully, accepts email, and avoids double-TLS', async () => {
    const server = new FlexibleTestSmtpServer({ tlsMode: 'implicit' });
    activeServers.push(server);
    const port = await server.listen();

    // Configure with trusted test cert and SMTP_SECURE: true
    const { service } = createDeliveryService(port, {
      secure: true,
      requireTls: false,
      ca: TEST_CERT,
    });

    const command = buildCommand();
    const token = crypto.issue(command);
    const expiresAt = new Date(now.getTime() + 900_000);

    const outcome = await service.deliver(
      command,
      token,
      expiresAt,
      randomUUID(),
    );
    expect(outcome).toEqual({ outcome: 'sent' });

    expect(server.capturedEmails).toHaveLength(1);
    expect(server.capturedEmails[0]?.to).toContain(`<${targetUser.email}>`);
  });

  it('Scenario 3 (Mandatory STARTTLS): upgrades TLS before email data and delivers successfully', async () => {
    const server = new FlexibleTestSmtpServer({
      tlsMode: 'starttls',
      supportStartTls: true,
    });
    activeServers.push(server);
    const port = await server.listen();

    const { service } = createDeliveryService(port, {
      secure: false,
      requireTls: true,
      ca: TEST_CERT,
    });

    const command = buildCommand();
    const token = crypto.issue(command);
    const expiresAt = new Date(now.getTime() + 900_000);

    const outcome = await service.deliver(
      command,
      token,
      expiresAt,
      randomUUID(),
    );
    expect(outcome).toEqual({ outcome: 'sent' });

    expect(server.capturedEmails).toHaveLength(1);
    expect(server.capturedEmails[0]?.to).toContain(`<${targetUser.email}>`);
  });

  it('Scenario 4 (Untrusted certificate): rejects with EMAIL.SEND_FAILED when CA is not trusted', async () => {
    const server = new FlexibleTestSmtpServer({ tlsMode: 'implicit' });
    activeServers.push(server);
    const port = await server.listen();

    // Do NOT trust TEST_CERT (use default system trust which does not include self-signed test cert)
    const { service } = createDeliveryService(port, {
      secure: true,
      requireTls: false,
      // no ca provided
    });

    const command = buildCommand();
    const token = crypto.issue(command);
    const expiresAt = new Date(now.getTime() + 900_000);

    await expect(
      service.deliver(command, token, expiresAt, randomUUID()),
    ).rejects.toMatchObject({
      code: 'EMAIL.SEND_FAILED',
    });

    expect(server.capturedEmails).toHaveLength(0);
  });

  it('Scenario 5 (requireTLS when server lacks STARTTLS): rejects and prevents plaintext dispatch', async () => {
    const server = new FlexibleTestSmtpServer({
      tlsMode: 'none',
      supportStartTls: false,
    });
    activeServers.push(server);
    const port = await server.listen();

    const { service } = createDeliveryService(port, {
      secure: false,
      requireTls: true,
      ca: TEST_CERT,
    });

    const command = buildCommand();
    const token = crypto.issue(command);
    const expiresAt = new Date(now.getTime() + 900_000);

    await expect(
      service.deliver(command, token, expiresAt, randomUUID()),
    ).rejects.toMatchObject({
      code: 'EMAIL.SEND_FAILED',
    });

    expect(server.capturedEmails).toHaveLength(0);
  });

  it('Scenario 6a (Greeting hang): aborts with EMAIL.TIMEOUT and closes socket', async () => {
    const server = new FlexibleTestSmtpServer({ hangGreeting: true });
    activeServers.push(server);
    const port = await server.listen();

    const { transport } = createDeliveryService(port, {
      secure: false,
      requireTls: false,
    });

    // Call with 1000ms timeout
    const deliverPromise = transport.sendMail(
      {
        to: targetUser.email,
        subject: 'Timeout Test',
        text: 'Hello',
        html: '<p>Hello</p>',
      },
      1000,
    );

    await expect(deliverPromise).rejects.toMatchObject({
      code: 'EMAIL.TIMEOUT',
    });

    // Wait briefly and verify socket is destroyed
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(server.activeSockets.size).toBe(0);
  });

  it('Scenario 6b (DATA hang): aborts with EMAIL.TIMEOUT and closes socket after DATA stalls', async () => {
    const server = new FlexibleTestSmtpServer({ hangData: true });
    activeServers.push(server);
    const port = await server.listen();

    const { transport } = createDeliveryService(port, {
      secure: false,
      requireTls: false,
    });

    const deliverPromise = transport.sendMail(
      {
        to: targetUser.email,
        subject: 'DATA Hang Test',
        text: 'Hello Data Hang',
        html: '<p>Hello Data Hang</p>',
      },
      1500,
    );

    await expect(deliverPromise).rejects.toMatchObject({
      code: 'EMAIL.TIMEOUT',
    });

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(server.activeSockets.size).toBe(0);
  });
});
