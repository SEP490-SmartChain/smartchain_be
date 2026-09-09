import { EmailService } from './email.service';
import type { SmtpEmailTransport } from '../adapters/smtp-email-transport';

describe('EmailService', () => {
  let transport: jest.Mocked<SmtpEmailTransport>;
  let service: EmailService;

  beforeEach(() => {
    transport = {
      sendMail: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<SmtpEmailTransport>;

    service = new EmailService(transport);
  });

  it('renders OTP template and sends email via shared transport', async () => {
    await service.sendOtpEmail({
      toEmail: 'user@example.test',
      otp: '123456',
      fullName: 'Alice',
      expiresInMinutes: 10,
    });

    expect(transport.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'user@example.test',
        subject: '[SmartChain] Your Verification Code: 123456',
        html: expect.stringContaining('123456'),
      }),
    );
  });
});
