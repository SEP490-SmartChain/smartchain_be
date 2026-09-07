import { Test, TestingModule } from '@nestjs/testing';

import { PrismaService } from '@smartchain/db';

import { EmailVerificationService } from './email-verification.service';
import { EmailService } from './email.service';

describe('EmailVerificationService', () => {
  let service: EmailVerificationService;
  let emailService: jest.Mocked<EmailService>;
  let prismaService: jest.Mocked<PrismaService>;

  beforeEach(async () => {
    const mockEmailService = {
      sendOtpEmail: jest.fn().mockResolvedValue(undefined),
    };
    const mockPrismaService = {
      $transaction: jest.fn().mockImplementation((fn) =>
        fn({
          $queryRaw: jest.fn().mockResolvedValue([]),
          user: {
            findFirst: jest.fn().mockResolvedValue(null),
          },
        }),
      ),
      user: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailVerificationService,
        { provide: EmailService, useValue: mockEmailService },
        { provide: PrismaService, useValue: mockPrismaService },
      ],
    }).compile();

    service = module.get<EmailVerificationService>(EmailVerificationService);
    emailService = module.get(EmailService);
    prismaService = module.get(PrismaService);
  });

  it('sends verification OTP successfully', async () => {
    const res = await service.sendVerificationOtp('test@example.com');
    expect(res.messageKey).toBe('auth.otpSentSuccess');
    expect(emailService.sendOtpEmail).toHaveBeenCalledWith({
      toEmail: 'test@example.com',
      otp: expect.any(String),
    });
  });

  it('verifies OTP successfully and updates database', async () => {
    await service.sendVerificationOtp('test@example.com');
    const sentOtp = (
      emailService.sendOtpEmail.mock.calls[0]?.[0] as { otp: string }
    ).otp;

    const res = await service.verifyOtp('test@example.com', sentOtp);
    expect(res.messageKey).toBe('auth.emailVerifiedSuccess');
    expect(prismaService.user.updateMany).toHaveBeenCalledWith({
      where: { email: 'test@example.com' },
      data: { emailVerifiedAt: expect.any(Date) },
    });
  });

  it('rejects when sending OTP again within 60s cooldown period', async () => {
    await service.sendVerificationOtp('test@example.com');
    await expect(
      service.sendVerificationOtp('test@example.com'),
    ).rejects.toMatchObject({
      code: 'AUTH.COOLDOWN_ACTIVE',
    });
  });

  it('rejects with AUTH.INVALID_OTP when OTP code is incorrect', async () => {
    await service.sendVerificationOtp('test@example.com');
    await expect(
      service.verifyOtp('test@example.com', '000000'),
    ).rejects.toMatchObject({
      code: 'AUTH.INVALID_OTP',
    });
  });

  it('rejects with AUTH.EMAIL_ALREADY_TAKEN when email already registered', async () => {
    prismaService.$transaction.mockImplementationOnce((fn: any) =>
      fn({
        $queryRaw: jest.fn().mockResolvedValue([]),
        user: { findFirst: jest.fn().mockResolvedValue({ id: 'existing-id' }) },
      }),
    );
    await expect(
      service.sendVerificationOtp('existing@example.com'),
    ).rejects.toMatchObject({
      code: 'AUTH.EMAIL_ALREADY_TAKEN',
    });
  });
});
