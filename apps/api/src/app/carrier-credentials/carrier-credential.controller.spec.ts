import {
  CarrierCredentialAuthType,
  CarrierCredentialStatus,
  DeploymentEnvironment,
} from '@prisma/client';
import type { Response } from 'express';

import type { CarrierCredentialService } from '@smartchain/catalog';
import type { AuthPrincipal } from '@smartchain/iam';

import { CarrierCredentialController } from './carrier-credential.controller';

describe('CarrierCredentialController', () => {
  let service: jest.Mocked<CarrierCredentialService>;
  let controller: CarrierCredentialController;
  let mockResponse: Response;

  const mockUser: AuthPrincipal = {
    userId: 'user-1',
    email: 'admin@example.com',
    fullName: 'Admin User',
    phone: null,
    avatarUrl: null,
    tenantId: 'tenant-1',
    roles: ['TENANT_ADMIN'],
    permissions: [],
    sessionId: 'session-1',
    actorScope: 'TENANT',
  };

  const mockDto = {
    id: 'cred-1',
    tenantId: 'tenant-1',
    carrierId: 'carrier-1',
    carrier: {
      id: 'carrier-1',
      code: 'GHN',
      name: 'Giao Hàng Nhanh',
      logoUrl: null,
    },
    name: 'GHN Kho 1',
    environment: DeploymentEnvironment.SANDBOX,
    authType: CarrierCredentialAuthType.API_TOKEN,
    maskedPreview: 'ghn_****8899',
    status: CarrierCredentialStatus.CONNECTED,
    lastPingAt: new Date(),
    lastPingMessage: 'Connected successfully',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    service = {
      create: jest.fn(),
      findAll: jest.fn(),
      findById: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      pingTest: jest.fn(),
    } as unknown as jest.Mocked<CarrierCredentialService>;

    controller = new CarrierCredentialController(service);

    mockResponse = {
      setHeader: jest.fn(),
    } as unknown as Response;
  });

  it('create sets no-store cache header and delegates to service with tenantId', async () => {
    service.create.mockResolvedValue(mockDto);

    const result = await controller.create(
      mockUser,
      {
        carrierId: 'carrier-1',
        name: 'GHN Kho 1',
        environment: DeploymentEnvironment.SANDBOX,
        authType: CarrierCredentialAuthType.API_TOKEN,
        credentials: { apiToken: 'ghn-token-8899' },
      },
      mockResponse,
    );

    expect(mockResponse.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'no-store',
    );
    expect(service.create).toHaveBeenCalledWith('tenant-1', expect.any(Object));
    expect(result.id).toBe('cred-1');
  });

  it('findAll delegates to service with tenantId', async () => {
    service.findAll.mockResolvedValue([mockDto]);

    const result = await controller.findAll(mockUser, {});
    expect(service.findAll).toHaveBeenCalledWith('tenant-1', {});
    expect(result).toHaveLength(1);
  });

  it('update delegates to service with tenantId and id', async () => {
    service.update.mockResolvedValue(mockDto);

    await controller.update(
      mockUser,
      'cred-1',
      { name: 'New Name' },
      mockResponse,
    );

    expect(service.update).toHaveBeenCalledWith('tenant-1', 'cred-1', {
      name: 'New Name',
    });
  });

  it('delete delegates to service with tenantId and id', async () => {
    service.delete.mockResolvedValue(undefined);

    const result = await controller.delete(mockUser, 'cred-1');
    expect(service.delete).toHaveBeenCalledWith('tenant-1', 'cred-1');
    expect(result.message).toContain('removed successfully');
  });

  it('pingTest delegates to service with tenantId and id', async () => {
    service.pingTest.mockResolvedValue({
      credentialId: 'cred-1',
      status: CarrierCredentialStatus.CONNECTED,
      latencyMs: 95,
      message: 'Connected',
      testedAt: new Date(),
    });

    const result = await controller.pingTest(mockUser, 'cred-1');
    expect(service.pingTest).toHaveBeenCalledWith('tenant-1', 'cred-1');
    expect(result.status).toBe(CarrierCredentialStatus.CONNECTED);
  });
});
