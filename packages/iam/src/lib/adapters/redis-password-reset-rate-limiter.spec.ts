import { ConfigService } from '@nestjs/config';
import type Redis from 'ioredis';

import { RedisPasswordResetRateLimiter } from './redis-password-reset-rate-limiter';

describe('RedisPasswordResetRateLimiter', () => {
  let mockRedis: Partial<Redis>;
  let mockConfigService: Partial<ConfigService>;
  let limiter: RedisPasswordResetRateLimiter;

  beforeEach(() => {
    mockRedis = {
      eval: jest.fn(),
      quit: jest.fn().mockResolvedValue('OK'),
      disconnect: jest.fn(),
    };
    mockConfigService = {
      get: jest.fn().mockReturnValue('redis://localhost:6379'),
    };
    limiter = new RedisPasswordResetRateLimiter(
      mockConfigService as ConfigService,
      mockRedis as Redis,
    );
  });

  describe('consumeIp', () => {
    it('should return true when redis returns 1', async () => {
      (mockRedis.eval as jest.Mock).mockResolvedValue(1);

      const allowed = await limiter.consumeIp('ip-digest-123');
      expect(allowed).toBe(true);
      expect(mockRedis.eval).toHaveBeenCalledWith(
        expect.stringContaining('INCR'),
        1,
        'iam:password-reset:ip:ip-digest-123',
        900,
        20,
      );
    });

    it('should return false when redis returns 0', async () => {
      (mockRedis.eval as jest.Mock).mockResolvedValue(0);

      const allowed = await limiter.consumeIp('ip-digest-123');
      expect(allowed).toBe(false);
    });

    it('should throw passwordResetUnavailable when redis eval throws error', async () => {
      (mockRedis.eval as jest.Mock).mockRejectedValue(
        new Error('Connection lost'),
      );

      await expect(limiter.consumeIp('ip-digest-123')).rejects.toThrow(
        expect.objectContaining({
          code: 'AUTH.PASSWORD_RESET_UNAVAILABLE',
          retryable: true,
        }),
      );
    });
  });

  describe('consumeConfirmAttempt', () => {
    it('should return true when redis returns 1', async () => {
      (mockRedis.eval as jest.Mock).mockResolvedValue(1);

      const allowed = await limiter.consumeConfirmAttempt('ip-digest-123');
      expect(allowed).toBe(true);
      expect(mockRedis.eval).toHaveBeenCalledWith(
        expect.stringContaining('INCR'),
        1,
        'iam:password-reset:confirm-ip:ip-digest-123',
        900,
        20,
      );
    });

    it('should return false when redis returns 0', async () => {
      (mockRedis.eval as jest.Mock).mockResolvedValue(0);

      const allowed = await limiter.consumeConfirmAttempt('ip-digest-123');
      expect(allowed).toBe(false);
    });

    it('should throw passwordResetUnavailable when redis eval throws error', async () => {
      (mockRedis.eval as jest.Mock).mockRejectedValue(
        new Error('Connection lost'),
      );

      await expect(
        limiter.consumeConfirmAttempt('ip-digest-123'),
      ).rejects.toThrow(
        expect.objectContaining({
          code: 'AUTH.PASSWORD_RESET_UNAVAILABLE',
          retryable: true,
        }),
      );
    });
  });

  describe('reserveEmail', () => {
    it('should return true when redis returns 1', async () => {
      (mockRedis.eval as jest.Mock).mockResolvedValue(1);

      const reserved = await limiter.reserveEmail('email-digest-456');
      expect(reserved).toBe(true);
      expect(mockRedis.eval).toHaveBeenCalledWith(
        expect.stringContaining('EXISTS'),
        2,
        'iam:password-reset:email:email-digest-456:cooldown',
        'iam:password-reset:email:email-digest-456:hour',
        60,
        3600,
        5,
      );
    });

    it('should return false when cooldown is active or hour limit exceeded (returns 0)', async () => {
      (mockRedis.eval as jest.Mock).mockResolvedValue(0);

      const reserved = await limiter.reserveEmail('email-digest-456');
      expect(reserved).toBe(false);
    });

    it('should throw passwordResetUnavailable when redis eval fails', async () => {
      (mockRedis.eval as jest.Mock).mockRejectedValue(
        new Error('Redis timeout'),
      );

      await expect(limiter.reserveEmail('email-digest-456')).rejects.toThrow(
        expect.objectContaining({
          code: 'AUTH.PASSWORD_RESET_UNAVAILABLE',
          retryable: true,
        }),
      );
    });
  });
});
