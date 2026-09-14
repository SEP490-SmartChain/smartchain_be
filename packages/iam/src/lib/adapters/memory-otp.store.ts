import { Injectable } from '@nestjs/common';

import { OtpStore } from '../ports/otp-store.port';

@Injectable()
export class MemoryOtpStore extends OtpStore {
  private readonly otps = new Map<string, { otp: string; expiresAt: number }>();
  private readonly cooldowns = new Map<string, number>();
  private readonly verified = new Map<string, number>();

  async setOtp(email: string, otp: string, ttlSeconds: number): Promise<void> {
    this.otps.set(email, {
      otp,
      expiresAt: Date.now() + ttlSeconds * 1000,
    });
  }

  async getOtp(email: string): Promise<string | null> {
    const record = this.otps.get(email);
    if (!record || Date.now() > record.expiresAt) {
      this.otps.delete(email);
      return null;
    }
    return record.otp;
  }

  async deleteOtp(email: string): Promise<void> {
    this.otps.delete(email);
  }

  async setCooldown(email: string, ttlSeconds: number): Promise<void> {
    this.cooldowns.set(email, Date.now() + ttlSeconds * 1000);
  }

  async getCooldown(email: string): Promise<number | null> {
    const expiry = this.cooldowns.get(email);
    if (!expiry || Date.now() > expiry) {
      this.cooldowns.delete(email);
      return null;
    }
    return expiry;
  }

  async setVerified(email: string, ttlSeconds: number): Promise<void> {
    this.verified.set(email, Date.now() + ttlSeconds * 1000);
  }

  async isVerified(email: string): Promise<boolean> {
    const expiry = this.verified.get(email);
    if (!expiry || Date.now() > expiry) {
      this.verified.delete(email);
      return false;
    }
    return true;
  }

  async consumeVerified(email: string): Promise<void> {
    this.verified.delete(email);
  }
}
