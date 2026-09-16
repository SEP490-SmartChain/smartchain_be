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
    [DeploymentEnvironment.SANDBOX]: 'https://partner.viettelpost.vn',
  },
  JT_EXPRESS: {
    [DeploymentEnvironment.PRODUCTION]: 'https://jtexpress.vn',
    [DeploymentEnvironment.SANDBOX]: 'https://dev-jtexpress.vn',
  },
});
