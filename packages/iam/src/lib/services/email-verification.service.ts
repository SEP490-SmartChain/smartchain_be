import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Optional } from '@nestjs/common';
import type { Queue } from 'bullmq';

import { PrismaService } from '@smartchain/db';

import {
  cooldownActive,
  emailAlreadyTaken,
  invalidOtp,
} from '../domain/auth.errors';
import { OtpStore } from '../ports/otp-store.port';
import { EMAIL_VERIFICATION_QUEUE } from '../processors/email.processor';
import { EmailService } from './email.service';

const OTP_TTL_SECONDS = 10 * 60; // 10 minutes
const COOLDOWN_TTL_SECONDS = 60; // 60 seconds
const VERIFIED_TTL_SECONDS = 15 * 60; // 15 minutes

@Injectable()
export class EmailVerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otpStore: OtpStore,
    @Optional()
    private readonly emailService?: EmailService,
    @Optional()
    @InjectQueue(EMAIL_VERIFICATION_QUEUE)
    private readonly emailQueue?: Queue,
  ) {}

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  async sendVerificationOtp(rawEmail: string): Promise<{ messageKey: string }> {
    const email = this.normalizeEmail(rawEmail);

    // Enforce 1 email = 1 workspace: check if email is already registered
    const existingUser = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.login_email', ${email}, true)`;
      return tx.user.findFirst({
        where: {
          email: { equals: email, mode: 'insensitive' },
          deletedAt: null,
        },
        select: { id: true },
      });
    });

    if (existingUser) {
      throw emailAlreadyTaken();
    }

    const cooldown = await this.otpStore.getCooldown(email);
    if (cooldown) {
      throw cooldownActive();
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();

    await this.otpStore.setOtp(email, otp, OTP_TTL_SECONDS);
    await this.otpStore.setCooldown(email, COOLDOWN_TTL_SECONDS);

    if (this.emailQueue) {
      await this.emailQueue.add(
        'send-otp',
        { toEmail: email, otp },
        { attempts: 3, backoff: { type: 'exponential', delay: 2000 } },
      );
    } else if (this.emailService) {
      await this.emailService.sendOtpEmail({ toEmail: email, otp });
    }

    return { messageKey: 'auth.otpSentSuccess' };
  }

  async verifyOtp(
    rawEmail: string,
    inputOtp: string,
  ): Promise<{ messageKey: string }> {
    const email = this.normalizeEmail(rawEmail);
    const storedOtp = await this.otpStore.getOtp(email);

    if (!storedOtp) {
      throw invalidOtp();
    }

    if (storedOtp !== inputOtp.trim()) {
      throw invalidOtp();
    }

    try {
      await this.prisma.user.updateMany({
        where: { email },
        data: { emailVerifiedAt: new Date() },
      });
    } catch {
      // Ignored for pre-registration where user row is not yet created
    }

    await this.otpStore.deleteOtp(email);

    // Mark email as verified for 15 minutes to complete registration
    await this.otpStore.setVerified(email, VERIFIED_TTL_SECONDS);

    return { messageKey: 'auth.emailVerifiedSuccess' };
  }

  async isEmailVerified(rawEmail: string): Promise<boolean> {
    const email = this.normalizeEmail(rawEmail);
    return this.otpStore.isVerified(email);
  }

  async consumeVerifiedEmail(rawEmail: string): Promise<void> {
    const email = this.normalizeEmail(rawEmail);
    await this.otpStore.consumeVerified(email);
  }
}
