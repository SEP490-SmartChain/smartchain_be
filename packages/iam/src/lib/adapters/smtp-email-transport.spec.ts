import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

import { ApplicationError } from '@smartchain/shared';

import {
  SmtpEmailTransport,
  isRetryableSmtpError,
  validateSmtpConfig,
} from './smtp-email-transport';

jest.mock('nodemailer');

const mockCreateTransport = nodemailer.createTransport as jest.Mock;

function configOf(values: Record<string, unknown>): ConfigService {
  return {
    get: jest.fn((key: string, defaultValue?: unknown) =>
      key in values ? values[key] : defaultValue,
    ),
  } as unknown as ConfigService;
}

const BASE_ENV = {
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: 587,
  SMTP_FROM: 'no-reply@smartchain.test',
};

describe('validateSmtpConfig', () => {
  it('normalizes localhost and applies defaults', () => {
    const config = validateSmtpConfig(
      configOf({ SMTP_HOST: 'localhost', SMTP_PORT: 1025 }),
    );

    expect(config).toMatchObject({
      host: '127.0.0.1',
      port: 1025,
      from: 'no-reply@smartchain.local',
      secure: false,
      requireTls: false,
    });
  });

  it('rejects an out-of-range port', () => {
    expect(() =>
      validateSmtpConfig(configOf({ ...BASE_ENV, SMTP_PORT: 70000 })),
    ).toThrow(/SMTP_PORT/);
  });

  it('rejects a partial credential pair', () => {
    expect(() =>
      validateSmtpConfig(configOf({ ...BASE_ENV, SMTP_USER: 'mailer' })),
    ).toThrow(/SMTP_USER and SMTP_PASSWORD/);
  });

  it('requires TLS in production when it is explicitly disabled', () => {
    expect(() =>
      validateSmtpConfig(
        configOf({
          ...BASE_ENV,
          NODE_ENV: 'production',
          SMTP_SECURE: 'false',
          SMTP_REQUIRE_TLS: 'false',
        }),
      ),
    ).toThrow(/production and staging/);
  });

  it('defaults requireTls on in production', () => {
    expect(
      validateSmtpConfig(configOf({ ...BASE_ENV, NODE_ENV: 'production' }))
        .requireTls,
    ).toBe(true);
  });
});

describe('isRetryableSmtpError', () => {
  it('treats SMTP 4xx and transient socket codes as retryable', () => {
    expect(isRetryableSmtpError({ responseCode: 421 })).toBe(true);
    expect(isRetryableSmtpError({ code: 'ECONNRESET' })).toBe(true);
  });

  it('treats SMTP 5xx and auth failures as terminal', () => {
    expect(isRetryableSmtpError({ responseCode: 550 })).toBe(false);
    expect(isRetryableSmtpError({ code: 'EAUTH' })).toBe(false);
    expect(isRetryableSmtpError('nope')).toBe(false);
  });
});

describe('SmtpEmailTransport.sendMail', () => {
  const sendMail = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    mockCreateTransport.mockReturnValue({ sendMail });
  });

  function build(): SmtpEmailTransport {
    return new SmtpEmailTransport(configOf(BASE_ENV));
  }

  it('sends with the configured from address', async () => {
    sendMail.mockResolvedValue({ messageId: '<x@smartchain.test>' });

    await build().sendMail({
      to: 'user@example.test',
      subject: 'Subject',
      html: '<p>Body</p>',
    });

    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'no-reply@smartchain.test',
        to: 'user@example.test',
        subject: 'Subject',
      }),
    );
  });

  it('maps a timeout to a retryable EMAIL.TIMEOUT error', async () => {
    sendMail.mockRejectedValue(
      Object.assign(new Error('timed out'), {
        code: 'ETIMEDOUT',
      }),
    );

    await expect(
      build().sendMail({ to: 'user@example.test', subject: 's', html: 'h' }),
    ).rejects.toMatchObject({ code: 'EMAIL.TIMEOUT', retryable: true });
  });

  it('maps an SMTP 5xx to a non-retryable EMAIL.SEND_FAILED error without leaking recipient', async () => {
    sendMail.mockRejectedValue(
      Object.assign(new Error('550 mailbox unavailable user@example.test'), {
        responseCode: 550,
      }),
    );

    let error: ApplicationError | null = null;
    try {
      await build().sendMail({
        to: 'user@example.test',
        subject: 's',
        html: 'h',
      });
    } catch (err) {
      error = err as ApplicationError;
    }

    expect(error?.code).toBe('EMAIL.SEND_FAILED');
    expect(error?.retryable).toBe(false);
    expect(error?.message).not.toContain('user@example.test');
  });
});
