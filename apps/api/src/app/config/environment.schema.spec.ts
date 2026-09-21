import { environmentSchema } from './environment.schema';

describe('environmentSchema', () => {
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
    });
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
});
