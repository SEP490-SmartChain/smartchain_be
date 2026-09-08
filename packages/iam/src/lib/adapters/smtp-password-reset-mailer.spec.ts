import type { SmtpEmailTransport } from './smtp-email-transport';
import { SmtpPasswordResetMailer } from './smtp-password-reset-mailer';

describe('SmtpPasswordResetMailer', () => {
  const mockTransport = {
    config: {
      from: 'SmartChain Support <noreply@smartchain.local>',
    },
    sendMail: jest.fn(),
  } as unknown as jest.Mocked<SmtpEmailTransport>;

  const sampleMail = {
    deliveryId: '550e8400-e29b-41d4-a716-446655440000',
    requestId: 'req-123',
    toEmail: 'target-user@external-domain.org',
    resetUrl: 'https://app.example.com/reset#token=sample-token-abc',
    expiresAt: new Date('2026-09-08T15:00:00.000Z'),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('sends email with correct fields and messageId using sender domain', async () => {
    mockTransport.sendMail.mockResolvedValueOnce(undefined);
    const mailer = new SmtpPasswordResetMailer(mockTransport);

    await mailer.send(sampleMail);

    expect(mockTransport.sendMail).toHaveBeenCalledTimes(1);
    const firstCall = mockTransport.sendMail.mock.calls[0];
    expect(firstCall).toBeDefined();
    if (!firstCall) throw new Error('Expected sendMail to have been called');
    const callArg = firstCall[0];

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

  it('re-throws error from transport without leaking reset token in error message', async () => {
    mockTransport.sendMail.mockRejectedValueOnce(new Error('SMTP down'));
    const mailer = new SmtpPasswordResetMailer(mockTransport);

    try {
      await mailer.send(sampleMail);
      fail('Expected send to throw');
    } catch (err: unknown) {
      const error = err as Error;
      expect(error.message).not.toContain(sampleMail.toEmail);
      expect(error.message).not.toContain(sampleMail.resetUrl);
    }
  });
});
