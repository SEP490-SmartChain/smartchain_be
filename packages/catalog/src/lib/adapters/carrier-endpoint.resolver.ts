import { Injectable, Logger } from '@nestjs/common';
import { DeploymentEnvironment } from '@prisma/client';

import { PrismaService } from '@smartchain/db';

import { CARRIER_DEFAULT_ENDPOINTS } from '../config/carrier-endpoint.config';
import { carrierNotFound } from '../domain/carrier-credential.errors';

@Injectable()
export class CarrierEndpointResolver {
  private readonly logger = new Logger(CarrierEndpointResolver.name);
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Resolves carrier base URL by prioritizing database-configured carrier_endpoints table,
   * falling back to the platform allowlist configuration.
   */
  async resolveBaseUrl(
    carrierCode: string,
    environment: DeploymentEnvironment,
  ): Promise<string> {
    const normalizedCode = carrierCode.toUpperCase().trim();

    try {
      const dbEndpoint = await this.prisma.carrierEndpoint.findFirst({
        where: {
          carrier: { code: normalizedCode, isActive: true, deletedAt: null },
          environment,
          isActive: true,
          deletedAt: null,
        },
        select: { baseUrl: true },
      });

      if (dbEndpoint?.baseUrl?.trim()) {
        return dbEndpoint.baseUrl.trim().replace(/\/+$/, '');
      }
    } catch {
      this.logger.warn('CARRIER.ENDPOINT_REGISTRY_UNAVAILABLE');
    }

    const platformConfig = CARRIER_DEFAULT_ENDPOINTS[normalizedCode];
    if (!platformConfig) {
      throw carrierNotFound();
    }

    const resolvedUrl = platformConfig[environment];
    return resolvedUrl.replace(/\/+$/, '');
  }
}
