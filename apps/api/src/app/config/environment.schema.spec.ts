import { environmentSchema } from './environment.schema';

describe('environmentSchema', () => {
  it('disables mock payments by default and requires explicit demo opt-in', () => {
    expect(
      environmentSchema.validate({}).value.COMMERCIAL_MOCK_PAYMENTS_ENABLED,
    ).toBe(false);
    expect(
      environmentSchema.validate({ COMMERCIAL_MOCK_PAYMENTS_ENABLED: 'true' })
        .value.COMMERCIAL_MOCK_PAYMENTS_ENABLED,
    ).toBe(true);
  });

  it('keeps optional AI off by default and requires explicit key/model when enabled', () => {
    const defaults = environmentSchema.validate({});
    expect(defaults.error).toBeUndefined();
    expect(defaults.value).toMatchObject({
      AI_ENABLED: false,
      AI_DAILY_REQUEST_LIMIT: 100,
      AI_TIMEOUT_MS: 10000,
    });
    const missing = environmentSchema.validate(
      { AI_ENABLED: 'true' },
      { abortEarly: false },
    );
    expect(missing.error?.details.map((item) => item.path[0])).toEqual(
      expect.arrayContaining(['ANTHROPIC_API_KEY', 'AI_MODEL']),
    );
    const valid = environmentSchema.validate({
      AI_ENABLED: 'true',
      ANTHROPIC_API_KEY: 'synthetic-test-key',
      AI_MODEL: 'claude-test-pinned',
      AI_DAILY_REQUEST_LIMIT: '50',
    });
    expect(valid.error).toBeUndefined();
    expect(valid.value).toMatchObject({
      AI_ENABLED: true,
      AI_DAILY_REQUEST_LIMIT: 50,
    });
  });

  it.each([
    { AI_DAILY_REQUEST_LIMIT: 0 },
    { AI_DAILY_REQUEST_LIMIT: 10001 },
    { AI_TIMEOUT_MS: 999 },
    { AI_TIMEOUT_MS: 30001 },
    {
      AI_ENABLED: 'true',
      ANTHROPIC_API_KEY: 'synthetic-test-key',
      AI_MODEL: 'http://foreign.example',
    },
  ])('rejects unsafe AI configuration %j', (value) => {
    expect(environmentSchema.validate(value).error).toBeDefined();
  });
  it('requires encryption key and key version in production', () => {
    const { error } = environmentSchema.validate(
      { NODE_ENV: 'production' },
      { abortEarly: false },
    );

    expect(error?.details.map((item) => item.path[0])).toEqual(
      expect.arrayContaining([
        'CREDENTIAL_ENCRYPTION_KEY',
        'CREDENTIAL_ENCRYPTION_KEY_VERSION',
      ]),
    );
  });
  it('collects all missing production secrets in one validation result', () => {
    const result = environmentSchema.validate(
      { NODE_ENV: 'production', PORT: 3000 },
      { abortEarly: false },
    );

    const messages =
      result.error?.details.map((detail) => detail.message) ?? [];
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringContaining('DATABASE_URL'),
        expect.stringContaining('JWT_ACCESS_SECRET'),
        expect.stringContaining('CREDENTIAL_ENCRYPTION_KEY'),
        expect.stringContaining('PASSWORD_RESET_SECRET'),
        expect.stringContaining('S3_SECRET_KEY'),
      ]),
    );
  });

  it('coerces safe local defaults and numeric port values', () => {
    const result = environmentSchema.validate({
      NODE_ENV: 'development',
      PORT: '3100',
    });

    expect(result.error).toBeUndefined();
    expect(result.value).toMatchObject({
      NODE_ENV: 'development',
      PORT: 3100,
      LOG_LEVEL: 'info',
      SWAGGER_ENABLED: true,
      TRUST_PROXY_HOPS: 0,
      S3_FORCE_PATH_STYLE: true,
      S3_PRESIGN_EXPIRES_SECONDS: 900,
      S3_PRESIGN_RATE_LIMIT_MAX: 10,
      S3_PRESIGN_RATE_LIMIT_WINDOW_SECONDS: 60,
      CATALOG_SYNC_RATE_LIMIT_MAX: 120,
      CATALOG_SYNC_RATE_LIMIT_WINDOW_SECONDS: 60,
    });
  });

  it('coerces the catalog sync quota and rejects a zero or unbounded quota', () => {
    const valid = environmentSchema.validate({
      CATALOG_SYNC_RATE_LIMIT_MAX: '600',
      CATALOG_SYNC_RATE_LIMIT_WINDOW_SECONDS: '300',
    });
    expect(valid.error).toBeUndefined();
    expect(valid.value).toMatchObject({
      CATALOG_SYNC_RATE_LIMIT_MAX: 600,
      CATALOG_SYNC_RATE_LIMIT_WINDOW_SECONDS: 300,
    });

    for (const invalid of [
      { CATALOG_SYNC_RATE_LIMIT_MAX: 0 },
      { CATALOG_SYNC_RATE_LIMIT_MAX: 10_001 },
      { CATALOG_SYNC_RATE_LIMIT_WINDOW_SECONDS: 0 },
      { CATALOG_SYNC_RATE_LIMIT_WINDOW_SECONDS: 3601 },
    ]) {
      expect(environmentSchema.validate(invalid).error).toBeDefined();
    }
  });

  it('coerces S3 presign settings and rejects unsafe expiry values', () => {
    const valid = environmentSchema.validate({
      S3_FORCE_PATH_STYLE: 'false',
      S3_PRESIGN_EXPIRES_SECONDS: '600',
      S3_PRESIGN_RATE_LIMIT_MAX: '12',
      S3_PRESIGN_RATE_LIMIT_WINDOW_SECONDS: '120',
    });
    expect(valid.error).toBeUndefined();
    expect(valid.value).toMatchObject({
      S3_FORCE_PATH_STYLE: false,
      S3_PRESIGN_EXPIRES_SECONDS: 600,
      S3_PRESIGN_RATE_LIMIT_MAX: 12,
      S3_PRESIGN_RATE_LIMIT_WINDOW_SECONDS: 120,
    });

    const invalid = environmentSchema.validate({
      S3_PRESIGN_EXPIRES_SECONDS: 3601,
    });
    expect(invalid.error).toBeDefined();
  });

  it('validates TRUST_PROXY_HOPS is 0 or 1, rejecting other values', () => {
    const validZero = environmentSchema.validate({ TRUST_PROXY_HOPS: 0 });
    expect(validZero.error).toBeUndefined();

    const validOne = environmentSchema.validate({ TRUST_PROXY_HOPS: 1 });
    expect(validOne.error).toBeUndefined();

    const invalidTwo = environmentSchema.validate({ TRUST_PROXY_HOPS: 2 });
    expect(invalidTwo.error).toBeDefined();

    const invalidNegative = environmentSchema.validate({
      TRUST_PROXY_HOPS: -1,
    });
    expect(invalidNegative.error).toBeDefined();
  });

  it('defaults UC-166 fulfillment SLA risk mode to off, bounds TTL and validates pilot warehouse scope', () => {
    const defaults = environmentSchema.validate({});
    expect(defaults.error).toBeUndefined();
    expect(defaults.value).toMatchObject({
      FULFILLMENT_SLA_RISK_MODE: 'off',
      FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES: '',
      FULFILLMENT_SLA_RISK_ALL_WAREHOUSES: false,
      FULFILLMENT_SLA_RISK_TTL_SECONDS: 600,
      FULFILLMENT_SLA_RISK_EXPLANATION_ENABLED: false,
      FULFILLMENT_SLA_RISK_EXPLANATION_TIMEOUT_MS: 8500,
      FULFILLMENT_SLA_RISK_EXPLANATION_DAILY_LIMIT: 500,
    });

    expect(
      environmentSchema.validate({
        FULFILLMENT_SLA_RISK_EXPLANATION_ENABLED: 'true',
        FULFILLMENT_SLA_RISK_EXPLANATION_TIMEOUT_MS: 10000,
        FULFILLMENT_SLA_RISK_EXPLANATION_DAILY_LIMIT: 200,
      }).error,
    ).toBeUndefined();
    expect(
      environmentSchema.validate({
        FULFILLMENT_SLA_RISK_EXPLANATION_TIMEOUT_MS: 100,
      }).error,
    ).toBeDefined();
    expect(
      environmentSchema.validate({
        FULFILLMENT_SLA_RISK_EXPLANATION_DAILY_LIMIT: 0,
      }).error,
    ).toBeDefined();

    expect(
      environmentSchema.validate({
        FULFILLMENT_SLA_RISK_MODE: 'serve',
        FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES:
          '00000400-0000-4000-8000-000000000001',
      }).error,
    ).toBeUndefined();
    expect(
      environmentSchema.validate({
        FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES: 'not-a-uuid',
      }).error,
    ).toBeDefined();
    expect(
      environmentSchema.validate({ FULFILLMENT_SLA_RISK_MODE: 'invalid' })
        .error,
    ).toBeDefined();
    expect(
      environmentSchema.validate({ FULFILLMENT_SLA_RISK_TTL_SECONDS: 59 })
        .error,
    ).toBeDefined();
  });
});
