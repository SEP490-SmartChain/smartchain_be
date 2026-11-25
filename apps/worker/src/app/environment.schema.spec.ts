import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { PrismaService } from '@orca/db';
import { FulfillmentSlaRiskProviderModule } from '@orca/platform';
import {
  FulfillmentSlaRiskRunner,
  FulfillmentSlaRiskWorkerModule,
  SlaMonitorService,
  TrackingWorkerModule,
} from '@orca/tracking';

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

  it('defaults UC-166 SLA risk to off with empty fail-closed pilot scope', () => {
    const result = workerEnvironmentSchema.validate({});
    expect(result.error).toBeUndefined();
    expect(result.value).toMatchObject({
      FULFILLMENT_SLA_RISK_MODE: 'off',
      FULFILLMENT_SLA_RISK_SOURCE: 'EMPIRICAL_DURATION',
      FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES: '',
      FULFILLMENT_SLA_RISK_ALL_WAREHOUSES: false,
      FULFILLMENT_SLA_RISK_INTERVAL_MS: 300000,
      FULFILLMENT_SLA_RISK_TTL_SECONDS: 600,
      FULFILLMENT_SLA_RISK_MAX_ACTIVE_PER_WAREHOUSE: 5000,
      FULFILLMENT_SLA_RISK_RETENTION_DAYS: 90,
    });
  });

  it('does not block worker boot when artifact path or digest is missing or invalid in serve mode (H5)', () => {
    expect(
      workerEnvironmentSchema.validate({
        FULFILLMENT_SLA_RISK_MODE: 'serve',
      }).error,
    ).toBeUndefined();

    expect(
      workerEnvironmentSchema.validate({
        FULFILLMENT_SLA_RISK_MODE: 'serve',
        FULFILLMENT_SLA_RISK_BASELINE_PATH: '/srv/models/baseline.json',
        FULFILLMENT_SLA_RISK_BASELINE_DIGEST: 'b'.repeat(64),
      }).error,
    ).toBeUndefined();

    expect(
      workerEnvironmentSchema.validate({
        FULFILLMENT_SLA_RISK_MODE: 'serve',
        FULFILLMENT_SLA_RISK_ARTIFACT_PATH:
          'https://evil.example.test/model.json',
        FULFILLMENT_SLA_RISK_ARTIFACT_DIGEST: 'not-a-digest',
      }).error,
    ).toBeUndefined();

    expect(
      workerEnvironmentSchema.validate({
        FULFILLMENT_SLA_RISK_MODE: 'shadow',
      }).error,
    ).toBeUndefined();
  });

  it('boots operational workers including UC-104 SlaMonitorService even when UC-166 serve mode lacks artifacts (H5)', async () => {
    const prevEnv = {
      FULFILLMENT_SLA_RISK_MODE: process.env['FULFILLMENT_SLA_RISK_MODE'],
      FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES:
        process.env['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'],
      FULFILLMENT_SLA_RISK_ARTIFACT_PATH:
        process.env['FULFILLMENT_SLA_RISK_ARTIFACT_PATH'],
      FULFILLMENT_SLA_RISK_ARTIFACT_DIGEST:
        process.env['FULFILLMENT_SLA_RISK_ARTIFACT_DIGEST'],
      SLA_MONITOR_ENABLED: process.env['SLA_MONITOR_ENABLED'],
    };
    process.env['FULFILLMENT_SLA_RISK_MODE'] = 'serve';
    process.env['FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES'] =
      '00000400-0000-4000-8000-000000000001';
    delete process.env['FULFILLMENT_SLA_RISK_ARTIFACT_PATH'];
    delete process.env['FULFILLMENT_SLA_RISK_ARTIFACT_DIGEST'];
    process.env['SLA_MONITOR_ENABLED'] = 'false';

    try {
      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            ignoreEnvFile: true,
            validationSchema: workerEnvironmentSchema,
            validationOptions: { abortEarly: false, allowUnknown: true },
          }),
          TrackingWorkerModule,
          FulfillmentSlaRiskWorkerModule.register(
            FulfillmentSlaRiskProviderModule,
          ),
        ],
      })
        .overrideProvider(PrismaService)
        .useValue({
          onModuleInit: jest.fn(),
          onModuleDestroy: jest.fn(),
          withSystemJobContext: jest.fn(),
        })
        .compile();

      await moduleRef.init();
      expect(moduleRef.get(SlaMonitorService)).toBeDefined();
      expect(moduleRef.get(FulfillmentSlaRiskRunner)).toBeDefined();
      await moduleRef.close();
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});
