import Joi from 'joi';

/**
 * Deployed workers must fail before consuming jobs if they cannot decrypt endpoint
 * secrets. Local development may leave it empty.
 */
export const workerEnvironmentSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'production')
    .default('development'),
  SIGNNOW_API_BASE_URL: Joi.string()
    .valid('https://api.signnow.com', 'https://api-eval.signnow.com')
    .default('https://api-eval.signnow.com'),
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
  AUTH_WEB_ORIGIN: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:2324'),
  S3_ENDPOINT: Joi.string()
    .uri({ scheme: ['http', 'https'] })
    .default('http://localhost:9000'),
  S3_REGION: Joi.string().default('us-east-1'),
  S3_BUCKET: Joi.string().default('smartchain-uploads'),
  S3_ACCESS_KEY: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.string().default('smartchain'),
  }),
  S3_SECRET_KEY: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.required(),
    otherwise: Joi.string().default('smartchain123'),
  }),
  S3_FORCE_PATH_STYLE: Joi.boolean()
    .truthy('true')
    .falsy('false')
    .default(true),
  CREDENTIAL_ENCRYPTION_KEY: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().hex().length(64).required(),
    otherwise: Joi.string().hex().length(64).allow('').optional(),
  }),
}).unknown(true);
