import Joi from 'joi';

const requiredInProduction = Joi.when('NODE_ENV', {
  is: 'production',
  then: Joi.string().required(),
  otherwise: Joi.string().allow('').optional(),
});

const requiredInProductionWithDefault = (defaultValue: string) =>
  Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().required(),
    otherwise: Joi.string().default(defaultValue),
  });

const secretRequiredInProduction = Joi.when('NODE_ENV', {
  is: 'production',
  then: Joi.string().min(32).required(),
  otherwise: Joi.string().min(16).optional(),
});

/** Fail fast and report every invalid environment variable in one startup error. */
export const environmentSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'staging', 'production')
    .default('development'),
  PORT: Joi.number().port().default(3000),
  LOG_LEVEL: Joi.string()
    .valid('fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent')
    .default('info'),
  ORCA_SELLER_NOTIFICATION_EDGE_KEY: Joi.string()
    .min(32)
    .max(256)
    .allow('')
    .optional(),
  ORCA_SELLER_NOTIFICATION_EDGE_TENANT_ID: Joi.string()
    .guid()
    .allow('')
    .optional(),
  SELLER_PORTAL_URL: Joi.string()
    .uri({ scheme: ['https', 'http'] })
    .optional(),
  SWAGGER_ENABLED: Joi.boolean().truthy('true').falsy('false').default(true),
  DATABASE_URL: requiredInProduction,
  DIRECT_DATABASE_URL: requiredInProduction,
  REDIS_URL: requiredInProduction,
  MONGO_URL: requiredInProduction,
  AI_ENABLED: Joi.boolean().truthy('true').falsy('false').default(false),
  ANTHROPIC_API_KEY: Joi.when('AI_ENABLED', {
    is: true,
    then: Joi.string().min(16).required(),
    otherwise: Joi.string().allow('').optional(),
  }),
  AI_MODEL: Joi.when('AI_ENABLED', {
    is: true,
    then: Joi.string()
      .pattern(/^claude-[A-Za-z0-9._-]{1,120}$/)
      .required(),
    otherwise: Joi.string().allow('').optional(),
  }),
  AI_DAILY_REQUEST_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(10_000)
    .default(100),
  AI_TIMEOUT_MS: Joi.number().integer().min(1000).max(30_000).default(10_000),
  FULFILLMENT_SLA_RISK_MODE: Joi.string()
    .valid('off', 'shadow', 'serve')
    .default('off'),
  FULFILLMENT_SLA_RISK_PILOT_WAREHOUSES: Joi.string()
    .pattern(
      /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\s*,\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})*)?$/i,
    )
    .allow('')
    .default(''),
  FULFILLMENT_SLA_RISK_ALL_WAREHOUSES: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(false),
  FULFILLMENT_SLA_RISK_TTL_SECONDS: Joi.number()
    .integer()
    .min(60)
    .max(86_400)
    .default(600),
  FULFILLMENT_SLA_RISK_EXPLANATION_ENABLED: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(false),
  DEMAND_FORECAST_API_KEY: Joi.string().allow('').max(4096).optional(),
  FULFILLMENT_SLA_RISK_GEMINI_MODEL: Joi.string().allow('').max(128).optional(),
  FULFILLMENT_SLA_RISK_GEMINI_ENDPOINT: Joi.string()
    .uri({ scheme: ['https'] })
    .allow('')
    .optional(),
  FULFILLMENT_SLA_RISK_EXPLANATION_TIMEOUT_MS: Joi.number()
    .integer()
    .min(500)
    .max(15_000)
    .default(8500),
  FULFILLMENT_SLA_RISK_EXPLANATION_DAILY_LIMIT: Joi.number()
    .integer()
    .min(1)
    .max(50_000)
    .default(500),
  AUTH_WEB_ORIGIN: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:2324'),
  SIGNNOW_API_BASE_URL: Joi.string()
    .valid('https://api.signnow.com', 'https://api-eval.signnow.com')
    .default('https://api-eval.signnow.com'),
  COMMERCIAL_MOCK_PAYMENTS_ENABLED: Joi.boolean().default(false),
  SIGNNOW_ADMIN_SIGNER_EMAIL: Joi.string()
    .email({ tlds: { allow: false } })
    .allow('')
    .optional(),
  SIGNNOW_ACCESS_TOKEN: Joi.string().allow('').optional(),
  SIGNNOW_TEMPLATE_ID: Joi.string()
    .pattern(/^[a-f0-9]{40}$/i)
    .allow('')
    .optional(),
  SIGNNOW_TIMEOUT_MS: Joi.number()
    .integer()
    .min(1000)
    .max(30000)
    .default(15000),
  SIGNNOW_WEBHOOK_SECRET: Joi.string().min(32).allow('').optional(),
  JWT_ACCESS_SECRET: secretRequiredInProduction,
  JWT_REFRESH_SECRET: secretRequiredInProduction,
  CREDENTIAL_ENCRYPTION_KEY: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().hex().length(64).required(),
    otherwise: Joi.string().hex().length(64).allow('').optional(),
  }),
  CREDENTIAL_ENCRYPTION_KEY_VERSION: Joi.string()
    .pattern(/^[A-Za-z0-9_.-]{1,50}$/)
    .when('NODE_ENV', { is: 'production', then: Joi.required() }),
  PASSWORD_RESET_SECRET: Joi.when('NODE_ENV', {
    is: Joi.valid('production', 'staging'),
    then: Joi.string().hex().length(64).required(),
    otherwise: Joi.string().hex().length(64).optional(),
  }),
  TRUST_PROXY_HOPS: Joi.number().integer().min(0).max(1).default(0),
  S3_ENDPOINT: requiredInProductionWithDefault('http://localhost:9000'),
  S3_REGION: requiredInProductionWithDefault('us-east-1'),
  S3_BUCKET: requiredInProductionWithDefault('orca-uploads'),
  S3_ACCESS_KEY: requiredInProductionWithDefault('orca'),
  S3_SECRET_KEY: requiredInProductionWithDefault('orca123'),
  S3_PRESIGN_ENDPOINT: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .allow('')
    .optional(),
  S3_FORCE_PATH_STYLE: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(true),
  S3_PRESIGN_EXPIRES_SECONDS: Joi.number()
    .integer()
    .min(60)
    .max(3600)
    .default(900),
  S3_PRESIGN_RATE_LIMIT_MAX: Joi.number().integer().min(1).max(100).default(10),
  S3_PRESIGN_RATE_LIMIT_WINDOW_SECONDS: Joi.number()
    .integer()
    .min(1)
    .max(3600)
    .default(60),
  CATALOG_SYNC_RATE_LIMIT_MAX: Joi.number()
    .integer()
    .min(1)
    .max(10_000)
    .default(120),
  CATALOG_SYNC_RATE_LIMIT_WINDOW_SECONDS: Joi.number()
    .integer()
    .min(1)
    .max(3600)
    .default(60),
}).unknown(true);

export const environmentValidationOptions = {
  abortEarly: false,
  allowUnknown: true,
} as const;
