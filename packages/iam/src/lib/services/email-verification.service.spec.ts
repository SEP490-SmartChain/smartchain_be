import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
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

  it('gửi OTP thành công', async () => {
    const res = await service.sendVerificationOtp('test@example.com');
    expect(res.message).toBe('OTP_SENT_SUCCESS');
    expect(emailService.sendOtpEmail).toHaveBeenCalledWith({
      toEmail: 'test@example.com',
      otp: expect.any(String),
    });
  });

  it('xác thực OTP thành công và cập nhật DB', async () => {
    await service.sendVerificationOtp('test@example.com');
    const sentOtp = (
      emailService.sendOtpEmail.mock.calls[0]?.[0] as { otp: string }
    ).otp;

    const res = await service.verifyOtp('test@example.com', sentOtp);
    expect(res.message).toBe('EMAIL_VERIFIED_SUCCESS');
    expect(prismaService.user.updateMany).toHaveBeenCalledWith({
      where: { email: 'test@example.com' },
      data: { emailVerifiedAt: expect.any(Date) },
    });
  });

  it('từ chối khi gửi lại quá nhanh (< 60s cooldown)', async () => {
    await service.sendVerificationOtp('test@example.com');
    await expect(
      service.sendVerificationOtp('test@example.com'),
    ).rejects.toThrow(BadRequestException);
  });

  it('xác thực thất bại khi OTP không đúng', async () => {
    await service.sendVerificationOtp('test@example.com');
    await expect(
      service.verifyOtp('test@example.com', '000000'),
    ).rejects.toThrow(BadRequestException);
  });
});
