import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { OtpStore } from '../ports/otp-store.port';

@Injectable()
export class RedisOtpStore extends OtpStore implements OnModuleDestroy {
  private readonly redis: Redis;

  constructor(config: ConfigService) {
    super();
    const redisUrl = config.getOrThrow<string>('REDIS_URL');
    this.redis = new Redis(redisUrl, {
      maxRetriesPerRequest: 3,
      enableReadyCheck: false,
      lazyConnect: false,
    });
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.redis.quit();
    } catch {
      // Ignored if Redis connection was already closed
    }
  }

  async setOtp(email: string, otp: string, ttlSeconds: number): Promise<void> {
    await this.redis.set(`auth:otp:${email}`, otp, 'EX', ttlSeconds);
  }

  async getOtp(email: string): Promise<string | null> {
    return this.redis.get(`auth:otp:${email}`);
  }

  async deleteOtp(email: string): Promise<void> {
    await this.redis.del(`auth:otp:${email}`);
  }

  async setCooldown(email: string, ttlSeconds: number): Promise<void> {
    await this.redis.set(
      `auth:cooldown:${email}`,
      Date.now().toString(),
      'EX',
      ttlSeconds,
    );
  }

  async getCooldown(email: string): Promise<number | null> {
    const val = await this.redis.get(`auth:cooldown:${email}`);
    return val ? Number(val) : null;
  }

  async setVerified(email: string, ttlSeconds: number): Promise<void> {
    await this.redis.set(`auth:verified:${email}`, 'true', 'EX', ttlSeconds);
  }

  async isVerified(email: string): Promise<boolean> {
    const val = await this.redis.get(`auth:verified:${email}`);
    return val === 'true';
  }

  async consumeVerified(email: string): Promise<void> {
    await this.redis.del(`auth:verified:${email}`);
  }
}
