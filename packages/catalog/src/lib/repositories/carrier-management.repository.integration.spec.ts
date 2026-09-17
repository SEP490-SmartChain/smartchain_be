import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import {
  CarrierCredentialAuthType,
  CarrierCredentialStatus,
  DeploymentEnvironment,
  PrismaClient,
  TenantStatus,
} from '@prisma/client';
import { PrismaService } from '@smartchain/db';

import { CarrierManagementRepository } from './carrier-management.repository';

const hasDbEnv =
  Boolean(
    process.env['CATALOG_TEST_OWNER_URL'] &&
      process.env['CATALOG_TEST_APP_URL'],
  ) ||
  Boolean(
    process.env['AUTH_TEST_OWNER_URL'] && process.env['AUTH_TEST_APP_URL'],
  );

const describeIntegration = hasDbEnv ? describe : describe.skip;

describeIntegration(
  'CarrierManagementRepository with real PostgreSQL FORCE RLS',
  () => {
    let ownerDb: PrismaClient;
    let appDb: PrismaService;
    let repository: CarrierManagementRepository;

    const ownerUrl =
      process.env['CATALOG_TEST_OWNER_URL'] ??
      process.env['AUTH_TEST_OWNER_URL'] ??
      '';
    const appUrl =
      process.env['CATALOG_TEST_APP_URL'] ??
      process.env['AUTH_TEST_APP_URL'] ??
      '';

    const tenantAId = randomUUID();
    const tenantBId = randomUUID();
    const tenantCId = randomUUID();

    const carrierAId = randomUUID(); // Active, Zeta
    const carrierBId = randomUUID(); // Active, Alpha
    const carrierCId = randomUUID(); // Inactive, Beta

    beforeAll(async () => {
      ownerDb = new PrismaClient({
        datasources: { db: { url: ownerUrl } },
      });
      appDb = new PrismaService({
        datasources: { db: { url: appUrl } },
      });
      repository = new CarrierManagementRepository(appDb);

      // 1. Create 3 tenants
      await ownerDb.tenant.createMany({
        data: [
          {
            id: tenantAId,
            name: 'RLS Carrier Tenant Alpha',
            slug: `carrier-alpha-${tenantAId}`,
            status: TenantStatus.ACTIVE,
          },
          {
            id: tenantBId,
            name: 'RLS Carrier Tenant Beta',
            slug: `carrier-beta-${tenantBId}`,
            status: TenantStatus.ACTIVE,
          },
          {
            id: tenantCId,
            name: 'RLS Carrier Tenant Gamma',
            slug: `carrier-gamma-${tenantCId}`,
            status: TenantStatus.ACTIVE,
          },
        ],
      });

      // 2. Create carriers with deliberate ordering and active flags
      await ownerDb.carrier.createMany({
        data: [
          {
            id: carrierAId,
            code: `ZETA_${carrierAId.slice(0, 6)}`,
            name: 'Zeta Express',
            isActive: true,
          },
          {
            id: carrierBId,
            code: `ALPHA_${carrierBId.slice(0, 6)}`,
            name: 'Alpha Delivery',
            isActive: true,
          },
          {
            id: carrierCId,
            code: `BETA_${carrierCId.slice(0, 6)}`,
            name: 'Beta Logistics',
            isActive: false,
          },
        ],
      });

      // 3. Create credentials for Carrier B:
      // - Tenant A has 2 CONNECTED credentials (duplicate)
      // - Tenant B has 1 CONNECTED credential
      // - Tenant C has 1 UNVERIFIED credential
      await ownerDb.tenantCarrierCredential.createMany({
        data: [
          {
            id: randomUUID(),
            tenantId: tenantAId,
            carrierId: carrierBId,
            name: 'Tenant A Primary Cred',
            environment: DeploymentEnvironment.SANDBOX,
            authType: CarrierCredentialAuthType.API_TOKEN,
            encryptedCredentials: { apiKey: 'dummy_token_1' },
            maskedPreview: 'API: ****1',
            status: CarrierCredentialStatus.CONNECTED,
          },
          {
            id: randomUUID(),
            tenantId: tenantAId,
            carrierId: carrierBId,
            name: 'Tenant A Secondary Cred',
            environment: DeploymentEnvironment.PRODUCTION,
            authType: CarrierCredentialAuthType.API_TOKEN,
            encryptedCredentials: { apiKey: 'dummy_token_2' },
            maskedPreview: 'API: ****2',
            status: CarrierCredentialStatus.CONNECTED,
          },
          {
            id: randomUUID(),
            tenantId: tenantBId,
            carrierId: carrierBId,
            name: 'Tenant B Cred',
            environment: DeploymentEnvironment.SANDBOX,
            authType: CarrierCredentialAuthType.API_TOKEN,
            encryptedCredentials: { apiKey: 'dummy_token_3' },
            maskedPreview: 'API: ****3',
            status: CarrierCredentialStatus.CONNECTED,
          },
          {
            id: randomUUID(),
            tenantId: tenantCId,
            carrierId: carrierBId,
            name: 'Tenant C Unverified Cred',
            environment: DeploymentEnvironment.SANDBOX,
            authType: CarrierCredentialAuthType.API_TOKEN,
            encryptedCredentials: { apiKey: 'dummy_token_4' },
            maskedPreview: 'API: ****4',
            status: CarrierCredentialStatus.UNVERIFIED,
          },
        ],
      });
    });

    afterAll(async () => {
      if (ownerDb) {
        await ownerDb.tenantCarrierCredential.deleteMany({
          where: { carrierId: { in: [carrierAId, carrierBId, carrierCId] } },
        });
        await ownerDb.carrier.deleteMany({
          where: { id: { in: [carrierAId, carrierBId, carrierCId] } },
        });
        await ownerDb.tenant.deleteMany({
          where: { id: { in: [tenantAId, tenantBId, tenantCId] } },
        });
        await ownerDb.$disconnect();
      }
      if (appDb) {
        await appDb.$disconnect();
      }
    });

    it('orders active carriers first, then by name asc, id asc', async () => {
      const result = await repository.findPaginatedCarriers({ limit: 50 });
      const targetIds: string[] = [carrierAId, carrierBId, carrierCId];
      const testCarriers = result.items.filter((c) => targetIds.includes(c.id));

      expect(testCarriers).toHaveLength(3);
      // Active Alpha should come before Active Zeta, and Inactive Beta should come last
      expect(testCarriers[0]?.id).toBe(carrierBId);
      expect(testCarriers[0]?.name).toBe('Alpha Delivery');
      expect(testCarriers[0]?.isActive).toBe(true);

      expect(testCarriers[1]?.id).toBe(carrierAId);
      expect(testCarriers[1]?.name).toBe('Zeta Express');
      expect(testCarriers[1]?.isActive).toBe(true);

      expect(testCarriers[2]?.id).toBe(carrierCId);
      expect(testCarriers[2]?.name).toBe('Beta Logistics');
      expect(testCarriers[2]?.isActive).toBe(false);
    });

    it('counts DISTINCT connected tenants under FORCE RLS, ignoring unverified credentials and duplicates', async () => {
      const detail = await repository.findCarrierById(carrierBId);
      expect(detail).not.toBeNull();
      // Tenant A (2 credentials) + Tenant B (1 credential) = 2 distinct connected tenants
      // Tenant C is UNVERIFIED, so must not be counted
      expect(detail?.connectedTenantsCount).toBe(2);

      const listResult = await repository.findPaginatedCarriers({ limit: 50 });
      const carrierBItem = listResult.items.find((c) => c.id === carrierBId);
      expect(carrierBItem).toBeDefined();
      expect(carrierBItem?.connectedTenantsCount).toBe(2);
    });

    it('defaults health status to UNKNOWN with null timestamp and latency', async () => {
      const detail = await repository.findCarrierById(carrierAId);
      expect(detail).not.toBeNull();
      expect(detail?.healthStatus).toBe('UNKNOWN');
      expect(detail?.lastHealthCheckAt).toBeNull();
      expect(detail?.latencyMs).toBeNull();
    });
  },
);
