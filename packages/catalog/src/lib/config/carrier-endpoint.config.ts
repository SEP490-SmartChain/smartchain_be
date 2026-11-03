import { DeploymentEnvironment } from '@prisma/client';

export interface CarrierEndpoints {
  readonly [DeploymentEnvironment.PRODUCTION]: string;
  readonly [DeploymentEnvironment.SANDBOX]: string;
}

/**
 * Platform allowlist default base URLs for supported 3PL carriers.
 * Per docs/CODE-CONVENTIONS.md section 11, base URLs must be config-driven
 * and respect the environment parameter.
 */
export const CARRIER_DEFAULT_ENDPOINTS: Readonly<
  Record<string, CarrierEndpoints>
> = Object.freeze({
  GHN: {
    [DeploymentEnvironment.PRODUCTION]:
      'https://online-gateway.ghn.vn/shiip/public-api',
    [DeploymentEnvironment.SANDBOX]:
      'https://dev-online-gateway.ghn.vn/shiip/public-api',
  },
  GHTK: {
    [DeploymentEnvironment.PRODUCTION]: 'https://services.giaohangtietkiem.vn',
    [DeploymentEnvironment.SANDBOX]: 'https://services-staging.ghtklab.com',
  },
  VIETTEL_POST: {
    [DeploymentEnvironment.PRODUCTION]: 'https://partner.viettelpost.vn',
    [DeploymentEnvironment.SANDBOX]: 'https://partnerdev.viettelpost.vn',
  },
  JT_EXPRESS: {
    [DeploymentEnvironment.PRODUCTION]: 'https://jtexpress.vn',
    [DeploymentEnvironment.SANDBOX]: 'https://dev-jtexpress.vn',
  },
});

/**
 * Carrier environment of this deployment (CARRIER_ENVIRONMENT). Dev/staging run SANDBOX,
 * the live server sets PRODUCTION in its own .env; no code change switches environments.
 * Admins never choose it per account, so a sandbox server cannot store production keys.
 */
export function configuredCarrierEnvironment(
  value: string | undefined,
): DeploymentEnvironment {
  const environment = value?.trim() || DeploymentEnvironment.SANDBOX;
  if (
    environment !== DeploymentEnvironment.SANDBOX &&
    environment !== DeploymentEnvironment.PRODUCTION
  )
    throw new Error('CARRIER_ENVIRONMENT must be SANDBOX or PRODUCTION');
  return environment;
}
