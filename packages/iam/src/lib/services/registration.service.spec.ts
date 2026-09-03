import { Test, TestingModule } from '@nestjs/testing';
import * as argon2 from 'argon2';

import { PrismaService } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';

import { RegistrationService } from './registration.service';
import { RegisterBusinessDto } from '../dto/register.dto';

jest.mock('argon2', () => ({
  hash: jest.fn().mockResolvedValue('mock_hashed_password'),
}));

describe('RegistrationService', () => {
  let service: RegistrationService;

  const mockPrismaService = {
    tenant: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    tenantSetting: {
      createMany: jest.fn(),
    },
    role: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    user: {
      create: jest.fn(),
    },
    userRole: {
      create: jest.fn(),
    },
    $transaction: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RegistrationService,
        { provide: PrismaService, useValue: mockPrismaService },
      ],
    }).compile();

    service = module.get<RegistrationService>(RegistrationService);

    jest.clearAllMocks();
  });

  describe('registerBusiness', () => {
    const validDto: RegisterBusinessDto = {
      fullName: 'Nguyễn Văn A',
      email: 'admin@abc.com',
      phone: '0901234567',
      companyName: 'Công ty TNHH ABC',
      taxId: '0123456789',
      password: 'Password123!',
    };

    it('should successfully register a new business', async () => {
      const mockTenant = {
        id: 'tenant-id',
        slug: 'cong-ty-tnhh-abc',
        status: 'ACTIVE',
      };
      const mockRole = { id: 'role-id', code: 'TENANT_ADMIN' };
      const mockUser = { id: 'user-id', email: 'admin@abc.com' };

      mockPrismaService.tenant.findUnique.mockResolvedValue(null);
      mockPrismaService.$transaction.mockImplementation(async (callback) =>
        callback({
          tenant: {
            create: jest.fn().mockResolvedValue(mockTenant),
          },
          tenantSetting: {
            createMany: jest.fn().mockResolvedValue({ count: 2 }),
          },
          role: {
            findUnique: jest.fn().mockResolvedValue(mockRole),
          },
          user: {
            create: jest.fn().mockResolvedValue(mockUser),
          },
          userRole: {
            create: jest.fn().mockResolvedValue({}),
          },
        }),
      );

      const result = await service.registerBusiness(validDto);

      expect(result).toEqual({
        tenantId: mockTenant.id,
        userId: mockUser.id,
        tenantSlug: mockTenant.slug,
      });
      expect(mockPrismaService.tenant.findUnique).toHaveBeenCalledWith({
        where: { slug: 'cong-ty-tnhh-abc' },
      });
    });

    it('should throw CONFLICT error if slug already exists', async () => {
      mockPrismaService.tenant.findUnique.mockResolvedValue({
        id: 'existing-id',
      });

      await expect(service.registerBusiness(validDto)).rejects.toThrow(
        ApplicationError,
      );
      await expect(service.registerBusiness(validDto)).rejects.toMatchObject({
        category: 'CONFLICT',
        code: 'IAM.SLUG_ALREADY_TAKEN',
      });
    });

    it('should generate correct slug from Vietnamese company name', async () => {
      const dtoWithVietnameseName: RegisterBusinessDto = {
        ...validDto,
        companyName: 'Công Ty Cổ Phần Đầu Tư & Phát Triển',
      };

      mockPrismaService.tenant.findUnique.mockResolvedValue(null);
      mockPrismaService.$transaction.mockImplementation(async (callback) =>
        callback({
          tenant: {
            create: jest.fn((data) =>
              Promise.resolve({ ...data.data, id: 'id' }),
            ),
          },
          tenantSetting: { createMany: jest.fn() },
          role: { findUnique: jest.fn().mockResolvedValue({ id: 'role-id' }) },
          user: { create: jest.fn().mockResolvedValue({ id: 'user-id' }) },
          userRole: { create: jest.fn() },
        }),
      );

      await service.registerBusiness(dtoWithVietnameseName);

      expect(mockPrismaService.tenant.findUnique).toHaveBeenCalledWith({
        where: { slug: 'cong-ty-co-phan-dau-tu-phat-trien' },
      });
    });

    it('should hash password using argon2', async () => {
      mockPrismaService.tenant.findUnique.mockResolvedValue(null);
      mockPrismaService.$transaction.mockImplementation(async (callback) =>
        callback({
          tenant: {
            create: jest.fn().mockResolvedValue({ id: 'id', slug: 'slug' }),
          },
          tenantSetting: { createMany: jest.fn() },
          role: { findUnique: jest.fn().mockResolvedValue({ id: 'role-id' }) },
          user: {
            create: jest.fn((data) => {
              // Verify passwordHash is provided
              expect(data.data.passwordHash).toBe('mock_hashed_password');
              return Promise.resolve({ id: 'user-id' });
            }),
          },
          userRole: { create: jest.fn() },
        }),
      );

      await service.registerBusiness(validDto);

      expect(argon2.hash).toHaveBeenCalledWith(validDto.password);
    });

    it('should save phone and taxId to TenantSetting', async () => {
      mockPrismaService.tenant.findUnique.mockResolvedValue(null);
      const createManySpy = jest.fn().mockResolvedValue({ count: 2 });

      mockPrismaService.$transaction.mockImplementation(async (callback) =>
        callback({
          tenant: {
            create: jest
              .fn()
              .mockResolvedValue({ id: 'tenant-id', slug: 'slug' }),
          },
          tenantSetting: { createMany: createManySpy },
          role: { findUnique: jest.fn().mockResolvedValue({ id: 'role-id' }) },
          user: { create: jest.fn().mockResolvedValue({ id: 'user-id' }) },
          userRole: { create: jest.fn() },
        }),
      );

      await service.registerBusiness(validDto);

      expect(createManySpy).toHaveBeenCalledWith({
        data: expect.arrayContaining([
          expect.objectContaining({
            key: 'COMPANY_PHONE',
            value: validDto.phone,
          }),
          expect.objectContaining({
            key: 'COMPANY_TAX_ID',
            value: validDto.taxId,
          }),
        ]),
      });
    });

    it('should work without taxId (optional field)', async () => {
      const dtoWithoutTaxId: RegisterBusinessDto = {
        ...validDto,
        taxId: undefined,
      };

      mockPrismaService.tenant.findUnique.mockResolvedValue(null);
      const createManySpy = jest.fn().mockResolvedValue({ count: 1 });

      mockPrismaService.$transaction.mockImplementation(async (callback) =>
        callback({
          tenant: {
            create: jest
              .fn()
              .mockResolvedValue({ id: 'tenant-id', slug: 'slug' }),
          },
          tenantSetting: { createMany: createManySpy },
          role: { findUnique: jest.fn().mockResolvedValue({ id: 'role-id' }) },
          user: { create: jest.fn().mockResolvedValue({ id: 'user-id' }) },
          userRole: { create: jest.fn() },
        }),
      );

      await service.registerBusiness(dtoWithoutTaxId);

      expect(createManySpy).toHaveBeenCalledWith({
        data: [expect.objectContaining({ key: 'COMPANY_PHONE' })],
      });
    });
  });
});
