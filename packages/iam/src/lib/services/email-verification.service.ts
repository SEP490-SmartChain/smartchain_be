import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '@smartchain/db';
import { EmailService } from './email.service';

@Injectable()
export class EmailVerificationService {
  private readonly otpStore = new Map<
    string,
    { otp: string; expiresAt: number }
  >();
  private readonly cooldownStore = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
  ) {}

  async sendVerificationOtp(email: string): Promise<{ message: string }> {
    const lastSent = this.cooldownStore.get(email);
    if (lastSent && Date.now() - lastSent < 60_000) {
      throw new BadRequestException('AUTH.COOLDOWN_ACTIVE');
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();

    this.otpStore.set(`otp:${email}`, {
      otp,
      expiresAt: Date.now() + 10 * 60_000,
    });

    this.cooldownStore.set(email, Date.now());

    await this.emailService.sendOtpEmail({ toEmail: email, otp });

    return { message: 'OTP_SENT_SUCCESS' };
  }

  async verifyOtp(
    email: string,
    inputOtp: string,
  ): Promise<{ message: string }> {
    const record = this.otpStore.get(`otp:${email}`);

    if (!record) {
      throw new BadRequestException('AUTH.INVALID_OTP');
    }

    if (Date.now() > record.expiresAt) {
      this.otpStore.delete(`otp:${email}`);
      throw new BadRequestException('AUTH.OTP_EXPIRED');
    }

    if (record.otp !== inputOtp) {
      throw new BadRequestException('AUTH.INVALID_OTP');
    }

    await this.prisma.user.updateMany({
      where: { email },
      data: { emailVerifiedAt: new Date() },
    });

    this.otpStore.delete(`otp:${email}`);

    return { message: 'EMAIL_VERIFIED_SUCCESS' };
  }
}
