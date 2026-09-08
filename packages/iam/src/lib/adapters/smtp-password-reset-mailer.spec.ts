import type * as nodemailer from 'nodemailer';

import type { PasswordResetConfig } from '../config/password-reset.config';
import {
  SmtpPasswordResetMailer,
  createSmtpTransporter,
  isRetryableSmtpError,
} from './smtp-password-reset-mailer';

describe('SmtpPasswordResetMailer', () => {
  const config: PasswordResetConfig = {
    secret: 'a'.repeat(64),
    webOrigin: 'https://app.example.com',
    smtp: {
      host: 'mail.smartchain.local',
      port: 587,
      from: 'SmartChain Support <noreply@smartchain.local>',
      user: 'smtp-user',
      pass: 'smtp-pass',
      secure: false,
      requireTls: true,
    },
  };

  const sampleMail = {
    deliveryId: '550e8400-e29b-41d4-a716-446655440000',
    requestId: 'req-123',
    toEmail: 'target-user@external-domain.org',
    resetUrl: 'https://app.example.com/reset#token=sample-token-abc',
    expiresAt: new Date('2026-09-08T15:00:00.000Z'),
  };

  let mockTransporter: { sendMail: jest.Mock };

  beforeEach(() => {
    mockTransporter = {
      sendMail: jest.fn().mockResolvedValue({ messageId: 'accepted-1' }),
    };
  });

  it('sends email with correct fields and messageId using sender domain', async () => {
    const mailer = new SmtpPasswordResetMailer(
      config,
      mockTransporter as unknown as nodemailer.Transporter,
    );

    await mailer.send(sampleMail);

    expect(mockTransporter.sendMail).toHaveBeenCalledTimes(1);
    const callArg = mockTransporter.sendMail.mock.calls[0][0];

    expect(callArg.from).toBe(config.smtp.from);
    expect(callArg.to).toBe(sampleMail.toEmail);
    expect(callArg.subject).toBe('[SmartChain] Đặt lại mật khẩu');
    expect(callArg.html).toContain('sample-token-abc');
    expect(callArg.text).toContain(sampleMail.resetUrl);
    expect(callArg.headers).toEqual({
      'X-Request-ID': sampleMail.requestId,
      'X-Delivery-ID': sampleMail.deliveryId,
    });

    // messageId must use sender domain (smartchain.local), NOT recipient domain (external-domain.org)
    expect(callArg.messageId).toBe(
      `<password-reset.${sampleMail.deliveryId}@smartchain.local>`,
    );
    expect(callArg.messageId).not.toContain('external-domain.org');
  });

  it('maps 4xx response codes to retryable ApplicationError', async () => {
    mockTransporter.sendMail.mockRejectedValue({
      responseCode: 451,
      message: 'Temporary local problem',
      code: 'EMESSAGE',
    });

    const mailer = new SmtpPasswordResetMailer(
      config,
      mockTransporter as unknown as nodemailer.Transporter,
    );

    await expect(mailer.send(sampleMail)).rejects.toMatchObject({
      code: 'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
      retryable: true,
    });
  });

  it('maps network timeouts to retryable ApplicationError', async () => {
    mockTransporter.sendMail.mockRejectedValue({
      code: 'ETIMEDOUT',
      message: 'Connection timed out',
    });

    const mailer = new SmtpPasswordResetMailer(
      config,
      mockTransporter as unknown as nodemailer.Transporter,
    );

    await expect(mailer.send(sampleMail)).rejects.toMatchObject({
      code: 'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
      retryable: true,
    });
  });

  it('maps 5xx response codes to permanent non-retryable ApplicationError', async () => {
    mockTransporter.sendMail.mockRejectedValue({
      responseCode: 550,
      message: 'Mailbox unavailable',
    });

    const mailer = new SmtpPasswordResetMailer(
      config,
      mockTransporter as unknown as nodemailer.Transporter,
    );

    await expect(mailer.send(sampleMail)).rejects.toMatchObject({
      code: 'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
      retryable: false,
    });
  });

  it('maps auth errors to non-retryable ApplicationError', async () => {
    mockTransporter.sendMail.mockRejectedValue({
      code: 'EAUTH',
      message: 'Invalid login',
    });

    const mailer = new SmtpPasswordResetMailer(
      config,
      mockTransporter as unknown as nodemailer.Transporter,
    );

    await expect(mailer.send(sampleMail)).rejects.toMatchObject({
      code: 'AUTH.PASSWORD_RESET_DELIVERY_FAILED',
      retryable: false,
    });
  });

  it('does not leak recipient email or reset token in error message', async () => {
    mockTransporter.sendMail.mockRejectedValue(new Error('SMTP down'));

    const mailer = new SmtpPasswordResetMailer(
      config,
      mockTransporter as unknown as nodemailer.Transporter,
    );

    try {
      await mailer.send(sampleMail);
      fail('Expected send to throw');
    } catch (err: unknown) {
      const error = err as Error;
      expect(error.message).not.toContain(sampleMail.toEmail);
      expect(error.message).not.toContain(sampleMail.resetUrl);
    }
  });

  it('isRetryableSmtpError correctly categorizes error types', () => {
    expect(isRetryableSmtpError({ responseCode: 421 })).toBe(true);
    expect(isRetryableSmtpError({ responseCode: 554 })).toBe(false);
    expect(isRetryableSmtpError({ code: 'ECONNRESET' })).toBe(true);
    expect(isRetryableSmtpError({ code: 'EENVELOPE' })).toBe(false);
    expect(isRetryableSmtpError(null)).toBe(false);
    expect(isRetryableSmtpError(new Error('plain error'))).toBe(false);
  });

  it('createSmtpTransporter creates transporter with specified config', () => {
    const transporter = createSmtpTransporter(config.smtp);
    expect(transporter).toBeDefined();
    expect(typeof transporter.sendMail).toBe('function');
  });
});
