import 'reflect-metadata';

import { PrismaService } from '@smartchain/db';

import { PasswordHasher } from '../adapters/password-hasher';
import type { RegisterBusinessDto } from '../dto/register.dto';
import { EmailVerificationService } from './email-verification.service';
import { RegistrationService } from './registration.service';

const validDto: RegisterBusinessDto = {
  fullName: 'Nguyễn Văn A',
  email: 'admin@abc.com',
  phone: '0901234567',
  companyName: 'Công ty TNHH ABC',
  taxId: '0123456789',
  password: 'Password123!',
};

type MockTx = {
  $queryRaw?: jest.Mock;
  $executeRaw: jest.Mock;
  tenant: { create: jest.Mock };
  tenantSetting: { createMany: jest.Mock };
  role: { findUnique: jest.Mock; create: jest.Mock };
  user: { create: jest.Mock; findFirst?: jest.Mock };
  userRole: { create: jest.Mock };
};

type MockPrisma = {
  tenant: { findUnique: jest.Mock; findMany: jest.Mock };
  tenantSetting: { createMany: jest.Mock; findFirst: jest.Mock };
  role: { findUnique: jest.Mock; create: jest.Mock };
  user: { create: jest.Mock; findFirst?: jest.Mock };
  userRole: { create: jest.Mock };
  $transaction: jest.Mock;
};

function createMockPrisma(): MockPrisma {
  return {
    tenant: { findUnique: jest.fn(), findMany: jest.fn() },
    tenantSetting: { createMany: jest.fn(), findFirst: jest.fn() },
    role: { findUnique: jest.fn(), create: jest.fn() },
    user: { create: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) },
    userRole: { create: jest.fn() },
    $transaction: jest.fn(),
  };
}

function harness() {
  const mockPrisma = createMockPrisma();
  mockPrisma.tenant.findUnique.mockResolvedValue(null);
  mockPrisma.tenantSetting.findFirst.mockResolvedValue(null);
  const passwords = new PasswordHasher();
  jest.spyOn(passwords, 'hash').mockResolvedValue('mock_hashed_password');

  const mockVerificationService = {
    isEmailVerified: jest.fn().mockResolvedValue(true),
    consumeVerifiedEmail: jest.fn().mockResolvedValue(undefined),
  };

  const service = new RegistrationService(
    mockPrisma as unknown as PrismaService,
    passwords,
    mockVerificationService as unknown as EmailVerificationService,
  );

  return { service, mockPrisma, passwords, mockVerificationService };
}

function setupSuccessfulTransaction(
  mockPrisma: MockPrisma,
  opts: {
    roleResult?: { id: string; code: string } | null;
    tenantSlug?: string;
  } = {},
) {
  const mockTenant = {
    id: 'tenant-id',
    slug: opts.tenantSlug ?? 'cong-ty-tnhh-abc',
    status: 'ACTIVE',
  };
  const mockRole =
    opts.roleResult !== undefined
      ? opts.roleResult
      : { id: 'role-id', code: 'TENANT_ADMIN' };
  const mockUser = { id: 'user-id', email: 'admin@abc.com' };

  mockPrisma.$transaction.mockImplementation(
    async (callback: (tx: MockTx) => Promise<unknown>) =>
      callback({
        $executeRaw: jest.fn().mockResolvedValue(1),
        tenant: {
          create: jest.fn().mockImplementation(async ({ data }) => ({
            ...mockTenant,
            slug: data.slug,
          })),
        },
        tenantSetting: {
          createMany: jest.fn().mockResolvedValue({ count: 2 }),
        },
        role: {
          findUnique: jest.fn().mockResolvedValue(mockRole),
          create: jest
            .fn()
            .mockResolvedValue({ id: 'new-role-id', code: 'TENANT_ADMIN' }),
        },
        user: {
          create: jest.fn().mockResolvedValue(mockUser),
          findFirst: jest.fn().mockResolvedValue(null),
        },
        userRole: { create: jest.fn().mockResolvedValue({}) },
      }),
  );

  return { mockTenant, mockUser };
}

describe('RegistrationService', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should throw VALIDATION error if email has not been pre-verified via OTP', async () => {
    const { service, mockVerificationService } = harness();
    mockVerificationService.isEmailVerified.mockResolvedValue(false);

    await expect(service.registerBusiness(validDto)).rejects.toMatchObject({
      category: 'VALIDATION',
      code: 'AUTH.EMAIL_NOT_VERIFIED',
      messageKey: 'auth.emailNotVerified',
    });
  });

  it('should successfully register a new business with base slug if not taken', async () => {
    const { service, mockPrisma, passwords } = harness();
    mockPrisma.tenantSetting.findFirst.mockResolvedValue(null);
    mockPrisma.tenant.findUnique.mockResolvedValue(null);
    const { mockTenant, mockUser } = setupSuccessfulTransaction(mockPrisma);

    const result = await service.registerBusiness(validDto);

    expect(result).toEqual({
      tenantId: mockTenant.id,
      userId: mockUser.id,
      tenantSlug: 'cong-ty-tnhh-abc',
    });
    expect(passwords.hash).toHaveBeenCalledWith(validDto.password);
    expect(mockPrisma.$transaction).toHaveBeenCalled();
  });

  it('should throw CONFLICT if company name or workspace slug is already taken', async () => {
    const { service, mockPrisma } = harness();
    mockPrisma.tenantSetting.findFirst.mockResolvedValue(null);
    mockPrisma.tenant.findUnique.mockResolvedValue({
      id: 'existing-tenant-id',
      slug: 'cong-ty-tnhh-abc',
    });

    await expect(service.registerBusiness(validDto)).rejects.toMatchObject({
      category: 'CONFLICT',
      code: 'AUTH.COMPANY_NAME_ALREADY_TAKEN',
      messageKey: 'auth.companyNameAlreadyTaken',
    });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    expect(mockPrisma.tenantSetting.findFirst).not.toHaveBeenCalled();
  });

  it('should throw CONFLICT if taxId is already registered by another workspace', async () => {
    const { service, mockPrisma } = harness();
    // Simulate taxId already registered in TenantSetting
    mockPrisma.tenantSetting.findFirst.mockResolvedValue({
      id: 'existing-setting-id',
      tenantId: 'other-tenant-id',
      key: 'COMPANY_TAX_ID',
      value: validDto.taxId,
    });

    await expect(service.registerBusiness(validDto)).rejects.toMatchObject({
      category: 'CONFLICT',
      code: 'AUTH.TAX_ID_ALREADY_TAKEN',
      messageKey: 'auth.taxIdAlreadyTaken',
    });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('should generate correct slug from Vietnamese company name', async () => {
    const { service, mockPrisma } = harness();
    mockPrisma.tenantSetting.findFirst.mockResolvedValue(null);
    mockPrisma.tenant.findMany.mockResolvedValue([]);
    setupSuccessfulTransaction(mockPrisma);

    const result = await service.registerBusiness({
      ...validDto,
      companyName: 'Công Ty Cổ Phần Đầu Tư & Phát Triển',
    });

    expect(result.tenantSlug).toBe('cong-ty-co-phan-dau-tu-phat-trien');
  });

  it('should hash password using PasswordHasher adapter (not argon2 directly)', async () => {
    const { service, mockPrisma, passwords } = harness();
    mockPrisma.tenantSetting.findFirst.mockResolvedValue(null);
    mockPrisma.tenant.findMany.mockResolvedValue([]);
    setupSuccessfulTransaction(mockPrisma);

    await service.registerBusiness(validDto);

    expect(passwords.hash).toHaveBeenCalledWith(validDto.password);
  });

  it('should save phone to the initial user and company contact settings', async () => {
    const { service, mockPrisma } = harness();
    mockPrisma.tenantSetting.findFirst.mockResolvedValue(null);
    mockPrisma.tenant.findMany.mockResolvedValue([]);

    const createManySpy = jest.fn().mockResolvedValue({ count: 2 });
    const userCreateSpy = jest.fn().mockResolvedValue({ id: 'user-id' });
    mockPrisma.$transaction.mockImplementation(
      async (callback: (tx: MockTx) => Promise<unknown>) =>
        callback({
          $executeRaw: jest.fn().mockResolvedValue(1),
          tenant: {
            create: jest
              .fn()
              .mockResolvedValue({ id: 'tenant-id', slug: 'cong-ty-tnhh-abc' }),
          },
          tenantSetting: { createMany: createManySpy },
          role: {
            findUnique: jest.fn().mockResolvedValue({ id: 'role-id' }),
            create: jest.fn(),
          },
          user: {
            create: userCreateSpy,
            findFirst: jest.fn().mockResolvedValue(null),
          },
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
    expect(userCreateSpy).toHaveBeenCalledWith({
      data: expect.objectContaining({ phone: validDto.phone }),
    });
  });

  it('should work without taxId (optional field)', async () => {
    const { service, mockPrisma } = harness();
    mockPrisma.tenant.findMany.mockResolvedValue([]);

    const createManySpy = jest.fn().mockResolvedValue({ count: 1 });
    mockPrisma.$transaction.mockImplementation(
      async (callback: (tx: MockTx) => Promise<unknown>) =>
        callback({
          $executeRaw: jest.fn().mockResolvedValue(1),
          tenant: {
            create: jest
              .fn()
              .mockResolvedValue({ id: 'tenant-id', slug: 'cong-ty-tnhh-abc' }),
          },
          tenantSetting: { createMany: createManySpy },
          role: {
            findUnique: jest.fn().mockResolvedValue({ id: 'role-id' }),
            create: jest.fn(),
          },
          user: {
            create: jest.fn().mockResolvedValue({ id: 'user-id' }),
            findFirst: jest.fn().mockResolvedValue(null),
          },
          userRole: { create: jest.fn() },
        }),
    );

    await service.registerBusiness({ ...validDto, taxId: undefined });

    expect(mockPrisma.tenantSetting.findFirst).not.toHaveBeenCalled();
    expect(createManySpy).toHaveBeenCalledWith({
      data: [expect.objectContaining({ key: 'COMPANY_PHONE' })],
    });
  });

  it('should fallback to create TENANT_ADMIN role if not found in DB', async () => {
    const { service, mockPrisma } = harness();
    mockPrisma.tenantSetting.findFirst.mockResolvedValue(null);
    mockPrisma.tenant.findMany.mockResolvedValue([]);

    const createRoleSpy = jest
      .fn()
      .mockResolvedValue({ id: 'new-role-id', code: 'TENANT_ADMIN' });
    mockPrisma.$transaction.mockImplementation(
      async (callback: (tx: MockTx) => Promise<unknown>) =>
        callback({
          $executeRaw: jest.fn().mockResolvedValue(1),
          tenant: {
            create: jest
              .fn()
              .mockResolvedValue({ id: 'tenant-id', slug: 'cong-ty-tnhh-abc' }),
          },
          tenantSetting: { createMany: jest.fn() },
          role: {
            findUnique: jest.fn().mockResolvedValue(null),
            create: createRoleSpy,
          },
          user: {
            create: jest.fn().mockResolvedValue({ id: 'user-id' }),
            findFirst: jest.fn().mockResolvedValue(null),
          },
          userRole: { create: jest.fn() },
        }),
    );

    await service.registerBusiness(validDto);

    expect(createRoleSpy).toHaveBeenCalledWith({
      data: expect.objectContaining({ code: 'TENANT_ADMIN' }),
    });
  });

  it('should throw AUTH.EMAIL_ALREADY_TAKEN when email already belongs to a workspace', async () => {
    const { service, mockPrisma } = harness();

    mockPrisma.$transaction.mockImplementation(
      async (callback: (tx: MockTx) => Promise<unknown>) =>
        callback({
          $executeRaw: jest.fn().mockResolvedValue(1),
          tenant: { create: jest.fn() },
          tenantSetting: { createMany: jest.fn() },
          role: { findUnique: jest.fn(), create: jest.fn() },
          user: {
            create: jest.fn(),
            findFirst: jest.fn().mockResolvedValue({ id: 'existing-user-id' }),
          },
          userRole: { create: jest.fn() },
        }),
    );

    await expect(service.registerBusiness(validDto)).rejects.toMatchObject({
      code: 'AUTH.EMAIL_ALREADY_TAKEN',
    });
  });
});
