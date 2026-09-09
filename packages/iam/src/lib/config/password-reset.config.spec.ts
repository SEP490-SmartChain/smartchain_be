import { ConfigService } from '@nestjs/config';

import { validatePasswordResetConfig } from './password-reset.config';

describe('password-reset.config', () => {
  const validSecret =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  function createMockConfigService(
    values: Record<string, unknown>,
  ): ConfigService {
    return {
      get: jest.fn((key: string, defaultValue?: unknown) => {
        return key in values ? values[key] : defaultValue;
      }),
    } as unknown as ConfigService;
  }

  describe('validatePasswordResetConfig', () => {
    it('should validate valid configuration successfully', () => {
      const configService = createMockConfigService({
        PASSWORD_RESET_SECRET: validSecret,
        AUTH_WEB_ORIGIN: 'http://localhost:2324',
      });

      const result = validatePasswordResetConfig(configService);
      expect(result.secret).toBe(validSecret);
      expect(result.webOrigin).toBe('http://localhost:2324');
    });

    it('should fail fast if PASSWORD_RESET_SECRET is missing in production or staging', () => {
      const configService = createMockConfigService({
        NODE_ENV: 'production',
        AUTH_WEB_ORIGIN: 'https://smartchain.vn',
      });

      expect(() => validatePasswordResetConfig(configService)).toThrow(
        /PASSWORD_RESET_SECRET is required/,
      );
    });

    it('should fail fast if PASSWORD_RESET_SECRET is missing even in development (no hardcoded fallback)', () => {
      const configService = createMockConfigService({
        NODE_ENV: 'development',
        AUTH_WEB_ORIGIN: 'http://localhost:2324',
      });

      expect(() => validatePasswordResetConfig(configService)).toThrow(
        /PASSWORD_RESET_SECRET is required/,
      );
    });

    it('should fail fast and not echo secret value if PASSWORD_RESET_SECRET is invalid length or non-hex', () => {
      const badSecret = 'super-secret-that-is-not-hex-and-bad';
      const configService = createMockConfigService({
        PASSWORD_RESET_SECRET: badSecret,
        AUTH_WEB_ORIGIN: 'http://localhost:2324',
      });

      let errorThrown: Error | null = null;
      try {
        validatePasswordResetConfig(configService);
      } catch (err) {
        errorThrown = err as Error;
      }

      expect(errorThrown).not.toBeNull();
      expect(errorThrown?.message).toContain('PASSWORD_RESET_SECRET');
      expect(errorThrown?.message).not.toContain(badSecret);
    });

    it('should require HTTPS for AUTH_WEB_ORIGIN in production', () => {
      const configService = createMockConfigService({
        NODE_ENV: 'production',
        PASSWORD_RESET_SECRET: validSecret,
        AUTH_WEB_ORIGIN: 'http://app.example.com',
      });

      expect(() => validatePasswordResetConfig(configService)).toThrow(
        /AUTH_WEB_ORIGIN must use HTTPS in production/,
      );
    });

    it('should accept HTTPS for AUTH_WEB_ORIGIN in production', () => {
      const configService = createMockConfigService({
        NODE_ENV: 'production',
        PASSWORD_RESET_SECRET: validSecret,
        AUTH_WEB_ORIGIN: 'https://app.example.com',
      });

      const result = validatePasswordResetConfig(configService);
      expect(result.webOrigin).toBe('https://app.example.com');
    });

    it('should reject AUTH_WEB_ORIGIN with userinfo or query or fragment or path', () => {
      expect(() =>
        validatePasswordResetConfig(
          createMockConfigService({
            PASSWORD_RESET_SECRET: validSecret,
            AUTH_WEB_ORIGIN: 'https://user:pass@app.example.com',
          }),
        ),
      ).toThrow(/credentials/);

      expect(() =>
        validatePasswordResetConfig(
          createMockConfigService({
            PASSWORD_RESET_SECRET: validSecret,
            AUTH_WEB_ORIGIN: 'https://app.example.com?foo=bar',
          }),
        ),
      ).toThrow(/query or fragment/);

      expect(() =>
        validatePasswordResetConfig(
          createMockConfigService({
            PASSWORD_RESET_SECRET: validSecret,
            AUTH_WEB_ORIGIN: 'https://app.example.com/some/path',
          }),
        ),
      ).toThrow(/path/);
    });

    it('should reject non-localhost HTTP in development', () => {
      const configService = createMockConfigService({
        NODE_ENV: 'development',
        PASSWORD_RESET_SECRET: validSecret,
        AUTH_WEB_ORIGIN: 'http://evil.example.com',
      });

      expect(() => validatePasswordResetConfig(configService)).toThrow(
        /AUTH_WEB_ORIGIN/,
      );
    });

    it('should reject non-HTTP/HTTPS protocols like ftp://localhost even in development', () => {
      const configService = createMockConfigService({
        NODE_ENV: 'development',
        PASSWORD_RESET_SECRET: validSecret,
        AUTH_WEB_ORIGIN: 'ftp://localhost',
      });

      expect(() => validatePasswordResetConfig(configService)).toThrow(
        /AUTH_WEB_ORIGIN/,
      );
    });
  });
});
