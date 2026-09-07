import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Optional } from '@nestjs/common';
import type { Queue } from 'bullmq';

import { PrismaService } from '@smartchain/db';

import {
  cooldownActive,
  emailAlreadyTaken,
  invalidOtp,
  otpExpired,
} from '../domain/auth.errors';
import { EMAIL_VERIFICATION_QUEUE } from '../processors/email.processor';
import { EmailService } from './email.service';

@Injectable()
export class EmailVerificationService {
  private readonly otpStore = new Map<
    string,
    { otp: string; expiresAt: number }
  >();
  private readonly cooldownStore = new Map<string, number>();

  private readonly verifiedEmailsStore = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    @Optional()
    @InjectQueue(EMAIL_VERIFICATION_QUEUE)
    private readonly emailQueue?: Queue,
  ) {}

  async sendVerificationOtp(email: string): Promise<{ messageKey: string }> {
    // Enforce 1 email = 1 workspace: check if email is already registered
    const existingUser = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.login_email', ${email.toLowerCase()}, true)`;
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

    const lastSent = this.cooldownStore.get(email);
    if (lastSent && Date.now() - lastSent < 60_000) {
      throw cooldownActive();
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();

    this.otpStore.set(`otp:${email}`, {
      otp,
      expiresAt: Date.now() + 10 * 60_000,
    });

    this.cooldownStore.set(email, Date.now());

    if (this.emailQueue) {
      await this.emailQueue.add(
        'send-otp',
        { toEmail: email, otp },
        { attempts: 3, backoff: { type: 'exponential', delay: 2000 } },
      );
    } else {
      await this.emailService.sendOtpEmail({ toEmail: email, otp });
    }

    return { messageKey: 'auth.otpSentSuccess' };
  }

  async verifyOtp(
    email: string,
    inputOtp: string,
  ): Promise<{ messageKey: string }> {
    const record = this.otpStore.get(`otp:${email}`);

    if (!record) {
      throw invalidOtp();
    }

    if (Date.now() > record.expiresAt) {
      this.otpStore.delete(`otp:${email}`);
      throw otpExpired();
    }

    if (record.otp !== inputOtp) {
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

    this.otpStore.delete(`otp:${email}`);

    // Mark email as verified for 15 minutes to complete registration
    this.verifiedEmailsStore.set(email, Date.now() + 15 * 60_000);

    return { messageKey: 'auth.emailVerifiedSuccess' };
  }

  isEmailVerified(email: string): boolean {
    const expiresAt = this.verifiedEmailsStore.get(email);
    if (!expiresAt) {
      return false;
    }
    if (Date.now() > expiresAt) {
      this.verifiedEmailsStore.delete(email);
      return false;
    }
    return true;
  }

  consumeVerifiedEmail(email: string): void {
    this.verifiedEmailsStore.delete(email);
  }
}
