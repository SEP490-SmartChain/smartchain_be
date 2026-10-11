import Joi from 'joi';

/**
 * Deployed workers must fail before consuming jobs if they cannot decrypt endpoint
 * secrets. Local development may leave it empty.
 */
export const workerEnvironmentSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'test', 'production')
    .default('development'),
  CREDENTIAL_ENCRYPTION_KEY: Joi.when('NODE_ENV', {
    is: 'production',
    then: Joi.string().hex().length(64).required(),
    otherwise: Joi.string().hex().length(64).allow('').optional(),
  }),
}).unknown(true);
