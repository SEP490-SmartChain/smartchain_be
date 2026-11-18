import { workerEnvironmentSchema } from './environment.schema';

const storageConfig = {
  S3_ACCESS_KEY: 'synthetic-key',
  S3_SECRET_KEY: 'synthetic-secret',
};

describe('workerEnvironmentSchema', () => {
  const forecastConfig = {
    DEMAND_FORECAST_ENABLED: 'true',
    DEMAND_FORECAST_ENDPOINT: 'https://model.example.test/predict',
    DEMAND_FORECAST_API_KEY: 'synthetic-token',
    DEMAND_FORECAST_MODEL_ID: 'forecast-v1',
  };

  it('defaults forecast to disabled with no provider configuration', () => {
    expect(workerEnvironmentSchema.validate({}).value).toMatchObject({
      DEMAND_FORECAST_ENABLED: false,
      DEMAND_FORECAST_TIMEOUT_MS: 10000,
    });
    expect(
      workerEnvironmentSchema.validate(forecastConfig).error,
    ).toBeUndefined();
  });

  it.each([
    'http://model.example.test/predict',
    'https://user:pass@model.example.test/predict',
    'https://model.example.test/predict?token=synthetic',
    'https://model.example.test/predict#fragment',
  ])('rejects unsupported forecast URL %s when enabled', (endpoint) => {
    expect(
      workerEnvironmentSchema.validate({
        ...forecastConfig,
        DEMAND_FORECAST_ENDPOINT: endpoint,
      }).error,
    ).toBeDefined();
  });

  it('defaults the forecast provider to http and accepts only http or gemini', () => {
    expect(workerEnvironmentSchema.validate({}).value).toMatchObject({
      DEMAND_FORECAST_PROVIDER: 'http',
    });
    expect(
      workerEnvironmentSchema.validate({
        ...forecastConfig,
        DEMAND_FORECAST_PROVIDER: 'gemini',
      }).error,
    ).toBeUndefined();
    expect(
      workerEnvironmentSchema.validate({ DEMAND_FORECAST_PROVIDER: 'openai' })
        .error,
    ).toBeDefined();
  });

  it('requires credentials when enabled and keeps invalid tokens out of errors', () => {
    expect(
      workerEnvironmentSchema.validate({ DEMAND_FORECAST_ENABLED: true }).error,
    ).toBeDefined();
    const invalidToken = 'invalid synthetic token';
    const { error } = workerEnvironmentSchema.validate({
      ...forecastConfig,
      DEMAND_FORECAST_API_KEY: invalidToken,
    });
    expect(error?.message).toContain('DEMAND_FORECAST_API_KEY');
    expect(error?.message).not.toContain(invalidToken);
  });

  it('rejects a missing encryption key in production', () => {
    expect(
      workerEnvironmentSchema.validate({
        NODE_ENV: 'production',
        ...storageConfig,
      }).error,
    ).toBeDefined();
  });

  it.each(['invalid', 'ab'.repeat(31)])(
    'rejects a malformed encryption key %s',
    (key) => {
      expect(
        workerEnvironmentSchema.validate({
          NODE_ENV: 'development',
          CREDENTIAL_ENCRYPTION_KEY: key,
        }).error,
      ).toBeDefined();
    },
  );

  it('accepts a missing key in local development', () => {
    expect(
      workerEnvironmentSchema.validate({ NODE_ENV: 'development' }).error,
    ).toBeUndefined();
  });

  it('accepts an explicit encryption key and private storage credentials in production', () => {
    expect(
      workerEnvironmentSchema.validate({
        NODE_ENV: 'production',
        ...storageConfig,
        CREDENTIAL_ENCRYPTION_KEY: 'ab'.repeat(32),
      }).error,
    ).toBeUndefined();
  });
  it.each(['S3_ACCESS_KEY', 'S3_SECRET_KEY'])(
    'rejects missing private artifact credential %s in production',
    (field) => {
      const configured = {
        NODE_ENV: 'production',
        ...storageConfig,
        CREDENTIAL_ENCRYPTION_KEY: 'ab'.repeat(32),
        [field]: undefined,
      };
      const { error } = workerEnvironmentSchema.validate(configured);
      expect(error?.details.map((detail) => detail.path.join('.'))).toContain(
        field,
      );
    },
  );
});
