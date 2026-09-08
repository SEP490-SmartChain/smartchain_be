import { Test, TestingModule } from '@nestjs/testing';

import { PrismaService } from '@smartchain/db';

import { MemoryOtpStore } from '../adapters/memory-otp.store';
import { OtpStore } from '../ports/otp-store.port';
import { EmailVerificationService } from './email-verification.service';
import { EmailService } from './email.service';

describe('EmailVerificationService', () => {
  let service: EmailVerificationService;
  let emailService: jest.Mocked<EmailService>;
  let prismaService: jest.Mocked<PrismaService>;
  let otpStore: OtpStore;

  beforeEach(async () => {
    const mockEmailService = {
      sendOtpEmail: jest.fn().mockResolvedValue(undefined),
    };
    const mockPrismaService = {
      $transaction: jest
        .fn()
        .mockImplementation((fn: (tx: unknown) => unknown) =>
          fn({
            $queryRaw: jest.fn().mockResolvedValue([]),
            $executeRaw: jest.fn().mockResolvedValue(1),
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
        { provide: OtpStore, useClass: MemoryOtpStore },
        { provide: EmailService, useValue: mockEmailService },
        { provide: PrismaService, useValue: mockPrismaService },
      ],
    }).compile();

    service = module.get<EmailVerificationService>(EmailVerificationService);
    emailService = module.get(EmailService);
    prismaService = module.get(PrismaService);
    otpStore = module.get<OtpStore>(OtpStore);
  });

  it('sends verification OTP successfully', async () => {
    const res = await service.sendVerificationOtp('test@example.com');
    expect(res.messageKey).toBe('auth.otpSentSuccess');
    expect(emailService.sendOtpEmail).toHaveBeenCalledWith({
      toEmail: 'test@example.com',
      otp: expect.any(String),
    });
  });

  it('normalizes uppercase email and verifies OTP successfully', async () => {
    await service.sendVerificationOtp('User@Example.COM');
    const sentOtp = (
      emailService.sendOtpEmail.mock.calls[0]?.[0] as { otp: string }
    ).otp;

    const res = await service.verifyOtp('user@example.com', sentOtp);
    expect(res.messageKey).toBe('auth.emailVerifiedSuccess');
    expect(await service.isEmailVerified('USER@EXAMPLE.COM')).toBe(true);

    await service.consumeVerifiedEmail('USER@example.com');
    expect(await service.isEmailVerified('user@example.com')).toBe(false);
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
    prismaService.$transaction.mockImplementationOnce(
      async (callback: unknown) =>
        (
          callback as (tx: {
            $queryRaw?: jest.Mock;
            $executeRaw: jest.Mock;
            user: { findFirst: jest.Mock };
          }) => Promise<unknown>
        )({
          $queryRaw: jest.fn().mockResolvedValue([]),
          $executeRaw: jest.fn().mockResolvedValue(1),
          user: {
            findFirst: jest.fn().mockResolvedValue({ id: 'existing-id' }),
          },
        }),
    );
    await expect(
      service.sendVerificationOtp('existing@example.com'),
    ).rejects.toMatchObject({
      code: 'AUTH.EMAIL_ALREADY_TAKEN',
    });
  });

  it('enqueues job to email queue when queue is injected', async () => {
    const mockQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
    };

    const queueService = new EmailVerificationService(
      prismaService,
      otpStore,
      emailService,
      mockQueue as unknown as import('bullmq').Queue,
    );

    const res = await queueService.sendVerificationOtp('queue@example.com');
    expect(res.messageKey).toBe('auth.otpSentSuccess');
    expect(mockQueue.add).toHaveBeenCalledWith(
      'send-otp',
      { toEmail: 'queue@example.com', otp: expect.any(String) },
      expect.objectContaining({ attempts: 3 }),
    );
    expect(emailService.sendOtpEmail).not.toHaveBeenCalled();
  });
});
