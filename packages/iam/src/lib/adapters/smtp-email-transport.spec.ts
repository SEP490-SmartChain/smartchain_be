import { EventEmitter } from 'node:events';
import * as net from 'node:net';
import * as tls from 'node:tls';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

import {
  SmtpEmailTransport,
  isRetryableSmtpError,
  parseBoolean,
  validateSmtpConfig,
} from './smtp-email-transport';

jest.mock('nodemailer');
jest.mock('node:net', () => ({
  connect: jest.fn(() => ({
    once: jest.fn(),
    destroy: jest.fn(),
  })),
}));
jest.mock('node:tls', () => ({
  connect: jest.fn(() => ({
    once: jest.fn(),
    destroy: jest.fn(),
  })),
}));

describe('SmtpEmailTransport', () => {
  const mockCreateTransport = nodemailer.createTransport as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('parseBoolean', () => {
    it('returns default value when unset or null', () => {
      expect(parseBoolean(undefined, true, 'TEST_VAR')).toBe(true);
      expect(parseBoolean(undefined, false, 'TEST_VAR')).toBe(false);
      expect(parseBoolean(null, true, 'TEST_VAR')).toBe(true);
    });

    it('parses valid boolean, string, and numeric values', () => {
      expect(parseBoolean(true, false, 'TEST_VAR')).toBe(true);
      expect(parseBoolean(false, true, 'TEST_VAR')).toBe(false);
      expect(parseBoolean('true', false, 'TEST_VAR')).toBe(true);
      expect(parseBoolean('false', true, 'TEST_VAR')).toBe(false);
      expect(parseBoolean('TRUE', false, 'TEST_VAR')).toBe(true);
      expect(parseBoolean('1', false, 'TEST_VAR')).toBe(true);
      expect(parseBoolean('0', true, 'TEST_VAR')).toBe(false);
      expect(parseBoolean(1, false, 'TEST_VAR')).toBe(true);
      expect(parseBoolean(0, true, 'TEST_VAR')).toBe(false);
    });

    it('throws with variable name on empty string, whitespace, or invalid value without echoing secret', () => {
      expect(() => parseBoolean('', false, 'SMTP_SECURE')).toThrow(
        /Invalid boolean value for SMTP_SECURE/,
      );
      expect(() => parseBoolean('   ', false, 'SMTP_SECURE')).toThrow(
        /Invalid boolean value for SMTP_SECURE/,
      );
      expect(() => parseBoolean('yes', false, 'SMTP_SECURE')).toThrow(
        /Invalid boolean value for SMTP_SECURE/,
      );
      expect(() =>
        parseBoolean('secret_value_123', false, 'SMTP_PASSWORD'),
      ).toThrow(/Invalid boolean value for SMTP_PASSWORD/);
      expect(() =>
        parseBoolean('secret_value_123', false, 'SMTP_PASSWORD'),
      ).not.toThrow(/secret_value_123/);
    });
  });

  describe('validateSmtpConfig', () => {
    it('validates and parses valid config in development', () => {
      const config = new ConfigService({
        NODE_ENV: 'development',
        SMTP_HOST: 'localhost',
        SMTP_PORT: '1025',
        SMTP_FROM: 'no-reply@example.test',
      });
      const result = validateSmtpConfig(config);
      expect(result.host).toBe('127.0.0.1');
      expect(result.port).toBe(1025);
      expect(result.from).toBe('no-reply@example.test');
      expect(result.secure).toBe(false);
      expect(result.requireTls).toBe(false);
    });

    it('requires credentials to be paired', () => {
      const configWithOnlyUser = new ConfigService({
        SMTP_USER: 'admin',
      });
      expect(() => validateSmtpConfig(configWithOnlyUser)).toThrow(
        'SMTP_USER and SMTP_PASSWORD must either both be provided or both be omitted.',
      );
    });

    it('enforces TLS in production when neither secure nor requireTls is enabled', () => {
      const config = new ConfigService({
        NODE_ENV: 'production',
        SMTP_HOST: 'smtp.mailgun.org',
        SMTP_PORT: '587',
        SMTP_FROM: 'no-reply@example.test',
        SMTP_SECURE: 'false',
        SMTP_REQUIRE_TLS: 'false',
      });
      expect(() => validateSmtpConfig(config)).toThrow(
        'SMTP must use secure or requireTLS in production and staging environments.',
      );
    });
  });

  describe('isRetryableSmtpError', () => {
    it('treats network/transient codes as retryable', () => {
      expect(isRetryableSmtpError({ code: 'ETIMEDOUT' })).toBe(true);
      expect(isRetryableSmtpError({ code: 'ECONNREFUSED' })).toBe(true);
      expect(isRetryableSmtpError({ code: 'ECONNRESET' })).toBe(true);
      expect(isRetryableSmtpError({ code: 'SMTP_TIMEOUT' })).toBe(true);
      expect(isRetryableSmtpError({ code: 'EMAIL.TIMEOUT' })).toBe(true);
      expect(isRetryableSmtpError({ responseCode: 451 })).toBe(true);
    });

    it('treats permanent/auth errors as non-retryable', () => {
      expect(isRetryableSmtpError({ code: 'EAUTH' })).toBe(false);
      expect(isRetryableSmtpError({ code: 'EENVELOPE' })).toBe(false);
      expect(isRetryableSmtpError({ responseCode: 550 })).toBe(false);
      expect(isRetryableSmtpError(new Error('something else'))).toBe(false);
    });
  });

  describe('sendMail', () => {
    it('sends email successfully via transporter', async () => {
      const mockTransporter = {
        sendMail: jest.fn((options, callback) =>
          callback(null, { messageId: '123' }),
        ),
        close: jest.fn(),
      };
      mockCreateTransport.mockReturnValue(mockTransporter);

      const configService = new ConfigService({
        NODE_ENV: 'development',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: 1025,
        SMTP_FROM: 'test@example.test',
      });

      const transport = new SmtpEmailTransport(configService);
      await expect(
        transport.sendMail({
          to: 'user@example.test',
          subject: 'Test',
          html: '<p>Hello</p>',
        }),
      ).resolves.toBeUndefined();

      expect(mockTransporter.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          from: 'test@example.test',
          to: 'user@example.test',
          subject: 'Test',
        }),
        expect.any(Function),
      );
      expect(mockTransporter.close).toHaveBeenCalled();
    });

    it('times out, destroys socket, and rejects with EMAIL.TIMEOUT if send exceeds deadline', async () => {
      jest.useFakeTimers();

      let capturedGetSocket:
        | ((
            options: unknown,
            callback: (err: Error | null, socket?: unknown) => void,
          ) => void)
        | undefined;

      const mockTransporter = {
        sendMail: jest.fn(), // never calls callback
        close: jest.fn(),
      };
      mockCreateTransport.mockImplementation((opts) => {
        capturedGetSocket = opts.getSocket;
        return mockTransporter;
      });

      const configService = new ConfigService({
        NODE_ENV: 'development',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: 1025,
        SMTP_FROM: 'test@example.test',
      });

      const transport = new SmtpEmailTransport(configService);
      const sendPromise = transport.sendMail(
        {
          to: 'user@example.test',
          subject: 'Test',
          html: '<p>Hello</p>',
        },
        5000,
      );

      // Simulate getSocket callback giving an owned socket
      if (capturedGetSocket) {
        capturedGetSocket({}, () => {
          /* no-op */
        });
      }

      jest.advanceTimersByTime(5001);

      await expect(sendPromise).rejects.toMatchObject({
        code: 'EMAIL.TIMEOUT',
        retryable: true,
      });

      expect(mockTransporter.close).toHaveBeenCalled();

      jest.useRealTimers();
    });

    it('wraps transient SMTP failures in ApplicationError with EMAIL.SEND_FAILED', async () => {
      const mockTransporter = {
        sendMail: jest.fn((options, callback) =>
          callback({ code: 'ECONNREFUSED', responseCode: 421 }),
        ),
        close: jest.fn(),
      };
      mockCreateTransport.mockReturnValue(mockTransporter);

      const configService = new ConfigService({
        NODE_ENV: 'development',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: 1025,
        SMTP_FROM: 'test@example.test',
      });

      const transport = new SmtpEmailTransport(configService);
      await expect(
        transport.sendMail({
          to: 'user@example.test',
          subject: 'Test',
          html: '<p>Hello</p>',
        }),
      ).rejects.toMatchObject({
        code: 'EMAIL.SEND_FAILED',
        retryable: true,
      });
    });

    it('wraps permanent EAUTH failures in ApplicationError with EMAIL.SEND_FAILED and retryable=false', async () => {
      const mockTransporter = {
        sendMail: jest.fn((options, callback) =>
          callback({ code: 'EAUTH', responseCode: 535 }),
        ),
        close: jest.fn(),
      };
      mockCreateTransport.mockReturnValue(mockTransporter);

      const configService = new ConfigService({
        NODE_ENV: 'development',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: 1025,
        SMTP_FROM: 'test@example.test',
      });

      const transport = new SmtpEmailTransport(configService);
      await expect(
        transport.sendMail({
          to: 'user@example.test',
          subject: 'Test',
          html: '<p>Hello</p>',
        }),
      ).rejects.toMatchObject({
        code: 'EMAIL.SEND_FAILED',
        retryable: false,
      });
    });

    it('sets secured: true in getSocket callback when SMTP_SECURE is true', async () => {
      const mockSocket = Object.assign(new EventEmitter(), {
        destroy: jest.fn(),
      });
      (tls.connect as jest.Mock).mockReturnValue(mockSocket);

      let capturedGetSocket:
        | ((
            options: unknown,
            callback: (err: Error | null, socket?: unknown) => void,
          ) => void)
        | undefined;

      let sendMailCb: ((err: unknown) => void) | undefined;
      const mockTransporter = {
        sendMail: jest.fn((_options, callback) => {
          sendMailCb = callback;
        }),
        close: jest.fn(),
      };
      mockCreateTransport.mockImplementation((opts) => {
        capturedGetSocket = opts.getSocket;
        return mockTransporter;
      });

      const configService = new ConfigService({
        NODE_ENV: 'development',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: 465,
        SMTP_FROM: 'test@example.test',
        SMTP_SECURE: true,
      });

      const transport = new SmtpEmailTransport(configService);
      const sendPromise = transport.sendMail({
        to: 'user@example.test',
        subject: 'Test',
        html: '<p>Hello</p>',
      });

      expect(capturedGetSocket).toBeDefined();
      let callbackResult: unknown;
      if (capturedGetSocket) {
        capturedGetSocket({}, (_err: Error | null, res?: unknown) => {
          callbackResult = res;
        });
      }
      mockSocket.emit('secureConnect');

      sendMailCb?.(null);
      await expect(sendPromise).resolves.toBeUndefined();
      expect(callbackResult).toMatchObject({ secured: true });
    });

    it('sets secured: false in getSocket callback when SMTP_SECURE is false', async () => {
      const mockSocket = Object.assign(new EventEmitter(), {
        destroy: jest.fn(),
      });
      (net.connect as jest.Mock).mockReturnValue(mockSocket);

      let capturedGetSocket:
        | ((
            options: unknown,
            callback: (err: Error | null, socket?: unknown) => void,
          ) => void)
        | undefined;

      let sendMailCb: ((err: unknown) => void) | undefined;
      const mockTransporter = {
        sendMail: jest.fn((_options, callback) => {
          sendMailCb = callback;
        }),
        close: jest.fn(),
      };
      mockCreateTransport.mockImplementation((opts) => {
        capturedGetSocket = opts.getSocket;
        return mockTransporter;
      });

      const configService = new ConfigService({
        NODE_ENV: 'development',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: 587,
        SMTP_FROM: 'test@example.test',
        SMTP_SECURE: false,
      });

      const transport = new SmtpEmailTransport(configService);
      const sendPromise = transport.sendMail({
        to: 'user@example.test',
        subject: 'Test',
        html: '<p>Hello</p>',
      });

      expect(capturedGetSocket).toBeDefined();
      let callbackResult: unknown;
      if (capturedGetSocket) {
        capturedGetSocket({}, (_err: Error | null, res?: unknown) => {
          callbackResult = res;
        });
      }
      mockSocket.emit('connect');

      sendMailCb?.(null);
      await expect(sendPromise).resolves.toBeUndefined();
      expect(callbackResult).toMatchObject({ secured: false });
    });

    it('handles synchronous throw during sendMail and rejects with safe EMAIL.SEND_FAILED', async () => {
      const mockTransporter = {
        sendMail: jest.fn(() => {
          throw new Error('Immediate sync socket failure');
        }),
        close: jest.fn(),
      };
      mockCreateTransport.mockReturnValue(mockTransporter);

      const configService = new ConfigService({
        NODE_ENV: 'development',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: 1025,
        SMTP_FROM: 'test@example.test',
      });

      const transport = new SmtpEmailTransport(configService);
      await expect(
        transport.sendMail({
          to: 'user@example.test',
          subject: 'Test',
          html: '<p>Hello</p>',
        }),
      ).rejects.toMatchObject({
        code: 'EMAIL.SEND_FAILED',
        retryable: false,
      });
      expect(mockTransporter.close).toHaveBeenCalled();
    });
  });
});
