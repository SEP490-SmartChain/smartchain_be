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
    });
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
