import { ConfigService } from '@nestjs/config';

import { validatePasswordResetConfig } from './password-reset.config';

describe('validatePasswordResetConfig', () => {
  const validSecret =
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  function configOf(values: Record<string, unknown>): ConfigService {
    return {
      get: jest.fn((key: string, defaultValue?: unknown) =>
        key in values ? values[key] : defaultValue,
      ),
    } as unknown as ConfigService;
  }

  it('returns the lowercased secret and normalized origin for a valid config', () => {
    const result = validatePasswordResetConfig(
      configOf({
        PASSWORD_RESET_SECRET: validSecret.toUpperCase(),
        AUTH_WEB_ORIGIN: 'https://app.example.com/ignored/path',
      }),
    );

    expect(result.secret).toBe(validSecret);
    expect(result.webOrigin).toBe('https://app.example.com');
  });

  it('defaults the origin when AUTH_WEB_ORIGIN is not set', () => {
    const result = validatePasswordResetConfig(
      configOf({ PASSWORD_RESET_SECRET: validSecret }),
    );

    expect(result.webOrigin).toBe('http://localhost:2324');
  });

  it('rejects a missing secret', () => {
    expect(() =>
      validatePasswordResetConfig(
        configOf({ AUTH_WEB_ORIGIN: 'http://localhost:2324' }),
      ),
    ).toThrow(/PASSWORD_RESET_SECRET/);
  });

  it('rejects a non-hex or wrong-length secret without echoing its value', () => {
    const badSecret = 'super-secret-that-is-not-hex-and-bad';

    let error: Error | null = null;
    try {
      validatePasswordResetConfig(
        configOf({ PASSWORD_RESET_SECRET: badSecret }),
      );
    } catch (err) {
      error = err as Error;
    }

    expect(error?.message).toContain('PASSWORD_RESET_SECRET');
    expect(error?.message).not.toContain(badSecret);
  });

  it('rejects an AUTH_WEB_ORIGIN that is not a valid URL', () => {
    expect(() =>
      validatePasswordResetConfig(
        configOf({
          PASSWORD_RESET_SECRET: validSecret,
          AUTH_WEB_ORIGIN: 'not a url',
        }),
      ),
    ).toThrow(/AUTH_WEB_ORIGIN/);
  });
});
