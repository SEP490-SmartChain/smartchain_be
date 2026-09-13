import {
  CarrierCredentialAuthType,
  CarrierCredentialStatus,
  DeploymentEnvironment,
} from '@prisma/client';

import { CatalogClock } from '../adapters/catalog-clock';
import { CredentialCrypto } from '../adapters/credential-crypto';
import {
  CarrierCredentialRepository,
  type CarrierCredentialRecord,
} from '../ports/carrier-credential.repository';
import { CarrierCredentialService } from './carrier-credential.service';
import { CarrierPingService } from './carrier-ping.service';

describe('CarrierCredentialService', () => {
  let repository: jest.Mocked<CarrierCredentialRepository>;
  let crypto: jest.Mocked<CredentialCrypto>;
  let pingService: jest.Mocked<CarrierPingService>;
  let clock: CatalogClock;
  let service: CarrierCredentialService;

  const mockCarrier = {
    id: 'carrier-1',
    code: 'GHTK',
    name: 'Giao Hàng Tiết Kiệm',
    logoUrl: null,
    isActive: true,
    deletedAt: null,
  };

  const mockRecord: CarrierCredentialRecord = {
    id: 'cred-1',
    tenantId: 'tenant-1',
    carrierId: 'carrier-1',
    name: 'GHTK Main',
    environment: DeploymentEnvironment.SANDBOX,
    authType: CarrierCredentialAuthType.API_TOKEN,
    encryptedCredentials: {
      iv: 'iv==',
      tag: 'tag==',
      ciphertext: 'data==',
    },
    accessTokenExpiresAt: null,
    maskedPreview: 'ghtk_****3f9a',
    status: CarrierCredentialStatus.UNVERIFIED,
    lastPingAt: null,
    lastPingMessage: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    carrier: mockCarrier,
  };

  beforeEach(() => {
    repository = {
      findActiveCarrier: jest.fn(),
      findByCarrierAndEnv: jest.fn(),
      findById: jest.fn(),
      findAll: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      softDelete: jest.fn(),
      updatePingResult: jest.fn(),
    } as unknown as jest.Mocked<CarrierCredentialRepository>;

    crypto = {
      encrypt: jest.fn().mockReturnValue({
        iv: 'iv==',
        tag: 'tag==',
        ciphertext: 'data==',
      }),
      decrypt: jest.fn().mockReturnValue({ apiToken: 'ghtk-raw-token-3f9a' }),
      mask: jest.fn().mockReturnValue('ghtk_****3f9a'),
    } as unknown as jest.Mocked<CredentialCrypto>;

    pingService = {
      ping: jest.fn(),
    } as unknown as jest.Mocked<CarrierPingService>;

    clock = new CatalogClock();
    service = new CarrierCredentialService(
      repository,
      crypto,
      pingService,
      clock,
    );
  });

  describe('create (Task 1-16)', () => {
    it('creates and encrypts credentials successfully', async () => {
      repository.findActiveCarrier.mockResolvedValue(mockCarrier);
      repository.findByCarrierAndEnv.mockResolvedValue(null);
      repository.create.mockResolvedValue(mockRecord);

      const result = await service.create('tenant-1', {
        carrierId: 'carrier-1',
        name: 'GHTK Main',
        environment: DeploymentEnvironment.SANDBOX,
        authType: CarrierCredentialAuthType.API_TOKEN,
        credentials: {
          apiToken: 'ghtk-raw-token-3f9a',
        },
      });

      expect(repository.findActiveCarrier).toHaveBeenCalledWith('carrier-1');
      expect(crypto.encrypt).toHaveBeenCalled();
      expect(crypto.mask).toHaveBeenCalledWith('GHTK', 'ghtk-raw-token-3f9a');
      expect(result.maskedPreview).toBe('ghtk_****3f9a');
      expect(result.status).toBe(CarrierCredentialStatus.UNVERIFIED);
    });

    it('rejects duplicate carrier in same environment with conflict error', async () => {
      repository.findActiveCarrier.mockResolvedValue(mockCarrier);
      repository.findByCarrierAndEnv.mockResolvedValue(mockRecord);

      await expect(
        service.create('tenant-1', {
          carrierId: 'carrier-1',
          name: 'Duplicate GHTK',
          environment: DeploymentEnvironment.SANDBOX,
          authType: CarrierCredentialAuthType.API_TOKEN,
          credentials: { apiToken: 'any' },
        }),
      ).rejects.toThrow();
    });
  });

  describe('update (Task 1-17)', () => {
    it('resets status to UNVERIFIED when key is updated', async () => {
      repository.findById.mockResolvedValue(mockRecord);
      repository.update.mockResolvedValue({
        ...mockRecord,
        maskedPreview: 'ghtk_****9999',
        status: CarrierCredentialStatus.UNVERIFIED,
      });

      const result = await service.update('tenant-1', 'cred-1', {
        credentials: { apiToken: 'new-token-9999' },
      });

      expect(crypto.encrypt).toHaveBeenCalled();
      expect(result.status).toBe(CarrierCredentialStatus.UNVERIFIED);
    });
  });

  describe('delete (Task 1-18)', () => {
    it('calls softDelete in repository', async () => {
      repository.findById.mockResolvedValue(mockRecord);
      repository.softDelete.mockResolvedValue(undefined);

      await service.delete('tenant-1', 'cred-1');
      expect(repository.softDelete).toHaveBeenCalledWith('tenant-1', 'cred-1');
    });
  });

  describe('pingTest (Task 1-19)', () => {
    it('decrypts credentials, calls pingService and updates repository', async () => {
      repository.findById.mockResolvedValue(mockRecord);
      pingService.ping.mockResolvedValue({
        status: CarrierCredentialStatus.CONNECTED,
        latencyMs: 120,
        message: 'Success',
      });
      repository.updatePingResult.mockResolvedValue(undefined);

      const result = await service.pingTest('tenant-1', 'cred-1');

      expect(crypto.decrypt).toHaveBeenCalledWith(
        mockRecord.encryptedCredentials,
      );
      expect(pingService.ping).toHaveBeenCalledWith(
        'GHTK',
        { apiToken: 'ghtk-raw-token-3f9a' },
        DeploymentEnvironment.SANDBOX,
      );
      expect(repository.updatePingResult).toHaveBeenCalledWith(
        'tenant-1',
        'cred-1',
        expect.objectContaining({
          status: CarrierCredentialStatus.CONNECTED,
          lastPingMessage: 'Success',
        }),
      );
      expect(result.status).toBe(CarrierCredentialStatus.CONNECTED);
    });
  });
});
