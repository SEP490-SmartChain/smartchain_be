import { ConfigService } from '@nestjs/config';

import {
  parseBoolean,
  validatePasswordResetConfig,
} from './password-reset.config';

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

  describe('parseBoolean', () => {
    it("should parse 'false' string as false", () => {
      expect(parseBoolean('false', true)).toBe(false);
      expect(parseBoolean('0', true)).toBe(false);
      expect(parseBoolean(false, true)).toBe(false);
    });

    it("should parse 'true' string as true", () => {
      expect(parseBoolean('true', false)).toBe(true);
      expect(parseBoolean('1', false)).toBe(true);
      expect(parseBoolean(true, false)).toBe(true);
    });

    it('should return defaultValue when value is undefined or empty', () => {
      expect(parseBoolean(undefined, true)).toBe(true);
      expect(parseBoolean(null, false)).toBe(false);
      expect(parseBoolean('', true)).toBe(true);
    });
  });

  describe('validatePasswordResetConfig', () => {
    it('should validate valid configuration successfully', () => {
      const configService = createMockConfigService({
        PASSWORD_RESET_SECRET: validSecret,
        AUTH_WEB_ORIGIN: 'http://localhost:3000',
        SMTP_HOST: '127.0.0.1',
        SMTP_PORT: 1025,
        SMTP_FROM: 'no-reply@smartchain.local',
        SMTP_SECURE: 'false',
        SMTP_REQUIRE_TLS: 'false',
      });

      const result = validatePasswordResetConfig(configService);
      expect(result.secret).toBe(validSecret);
      expect(result.webOrigin).toBe('http://localhost:3000');
      expect(result.smtp.host).toBe('127.0.0.1');
      expect(result.smtp.port).toBe(1025);
      expect(result.smtp.secure).toBe(false);
      expect(result.smtp.requireTls).toBe(false);
    });

    it('should fail fast if PASSWORD_RESET_SECRET is missing in production', () => {
      const configService = createMockConfigService({
        NODE_ENV: 'production',
        AUTH_WEB_ORIGIN: 'https://app.example.com',
      });

      expect(() => validatePasswordResetConfig(configService)).toThrow(
        /PASSWORD_RESET_SECRET/,
      );
    });

    it('should fallback to development secret when PASSWORD_RESET_SECRET is missing in non-production', () => {
      const configService = createMockConfigService({
        NODE_ENV: 'development',
        AUTH_WEB_ORIGIN: 'http://localhost:3000',
      });

      const result = validatePasswordResetConfig(configService);
      expect(result.secret).toBe(validSecret);
    });

    it('should fail fast and not echo secret value if PASSWORD_RESET_SECRET is invalid length or non-hex', () => {
      const badSecret = 'super-secret-that-is-not-hex-and-bad';
      const configService = createMockConfigService({
        PASSWORD_RESET_SECRET: badSecret,
        AUTH_WEB_ORIGIN: 'http://localhost:3000',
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

    it('should reject SMTP_USER without SMTP_PASSWORD and vice-versa', () => {
      expect(() =>
        validatePasswordResetConfig(
          createMockConfigService({
            PASSWORD_RESET_SECRET: validSecret,
            AUTH_WEB_ORIGIN: 'http://localhost:3000',
            SMTP_USER: 'admin',
          }),
        ),
      ).toThrow(/SMTP_USER and SMTP_PASSWORD/);

      expect(() =>
        validatePasswordResetConfig(
          createMockConfigService({
            PASSWORD_RESET_SECRET: validSecret,
            AUTH_WEB_ORIGIN: 'http://localhost:3000',
            SMTP_PASSWORD: 'secret',
          }),
        ),
      ).toThrow(/SMTP_USER and SMTP_PASSWORD/);
    });

    it('should reject SMTP_FROM with CR/LF', () => {
      expect(() =>
        validatePasswordResetConfig(
          createMockConfigService({
            PASSWORD_RESET_SECRET: validSecret,
            AUTH_WEB_ORIGIN: 'http://localhost:3000',
            SMTP_FROM: 'attacker@evil.com\r\nBcc: victim@example.com',
          }),
        ),
      ).toThrow(/SMTP_FROM/);
    });

    it('should reject invalid SMTP_PORT', () => {
      expect(() =>
        validatePasswordResetConfig(
          createMockConfigService({
            PASSWORD_RESET_SECRET: validSecret,
            AUTH_WEB_ORIGIN: 'http://localhost:3000',
            SMTP_PORT: 99999,
          }),
        ),
      ).toThrow(/SMTP_PORT/);
    });
  });
});
