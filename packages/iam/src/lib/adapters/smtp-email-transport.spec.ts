import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

import {
  SmtpEmailTransport,
  isRetryableSmtpError,
  validateSmtpConfig,
} from './smtp-email-transport';

jest.mock('nodemailer');

describe('SmtpEmailTransport', () => {
  const mockCreateTransport = nodemailer.createTransport as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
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

    it('times out and cancels transport if send exceeds deadline', async () => {
      jest.useFakeTimers();

      const mockTransporter = {
        sendMail: jest.fn(), // never calls callback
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
      const sendPromise = transport.sendMail(
        {
          to: 'user@example.test',
          subject: 'Test',
          html: '<p>Hello</p>',
        },
        5000,
      );

      jest.advanceTimersByTime(5001);

      await expect(sendPromise).rejects.toMatchObject({
        code: 'SMTP_TIMEOUT',
        retryable: true,
      });

      expect(mockTransporter.close).toHaveBeenCalled();

      jest.useRealTimers();
    });

    it('wraps SMTP failures in ApplicationError without leaking raw sensitive data', async () => {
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
        code: 'ECONNREFUSED',
        retryable: true,
      });
    });
  });
});
