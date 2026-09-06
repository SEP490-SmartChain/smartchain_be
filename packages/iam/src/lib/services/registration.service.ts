import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '@smartchain/db';

import { PasswordHasher } from '../adapters/password-hasher';
import { taxIdAlreadyTaken } from '../domain/auth.errors';
import type {
  RegisterBusinessDto,
  RegisterBusinessResponseData,
} from '../dto/register.dto';

@Injectable()
export class RegistrationService {
  private readonly logger = new Logger(RegistrationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordHasher,
  ) {}

  /**
   * Registers a new business workspace and its initial tenant administrator account (Self-Service SaaS).
   *
   * Creates Tenant, User, TenantSettings (phone, taxId), and assigns the TENANT_ADMIN role.
   * Supports cross-tenant email (the same email can register under multiple distinct tenants).
   */
  async registerBusiness(
    dto: RegisterBusinessDto,
  ): Promise<RegisterBusinessResponseData> {
    const { fullName, email, phone, companyName, taxId, password } = dto;

    // 1. If taxId is provided, check uniqueness across active tenants
    const sanitizedTaxId = taxId?.trim();
    if (sanitizedTaxId) {
      const existingTaxSetting = await this.prisma.tenantSetting.findFirst({
        where: {
          key: 'COMPANY_TAX_ID',
          value: sanitizedTaxId,
          deletedAt: null,
          tenant: { deletedAt: null },
        },
      });

      if (existingTaxSetting) {
        throw taxIdAlreadyTaken(sanitizedTaxId);
      }
    }

    // 2. Generate unique slug with auto-suffix (e.g. cong-ty-abc, cong-ty-abc-1, cong-ty-abc-2)
    const slug = await this.generateUniqueSlug(companyName);

    // 3. Hash password via shared PasswordHasher adapter
    const passwordHash = await this.passwords.hash(password);

    // 4. Transaction: Create Tenant → TenantSetting → Role fallback → User → UserRole
    const result = await this.prisma.$transaction(async (tx) => {
      // 4.1. Create Tenant
      const tenant = await tx.tenant.create({
        data: {
          name: companyName,
          slug,
          status: 'ACTIVE',
        },
      });

      // 4.2. Save phone and taxId to TenantSetting
      await tx.tenantSetting.createMany({
        data: [
          {
            tenantId: tenant.id,
            key: 'COMPANY_PHONE',
            value: phone,
          },
          ...(sanitizedTaxId
            ? [
                {
                  tenantId: tenant.id,
                  key: 'COMPANY_TAX_ID',
                  value: sanitizedTaxId,
                },
              ]
            : []),
        ],
      });

      // 4.3. Ensure TENANT_ADMIN role exists (fallback if seed hasn't run)
      let role = await tx.role.findUnique({
        where: { code: 'TENANT_ADMIN' },
      });

      if (!role) {
        this.logger.warn(
          'Role TENANT_ADMIN not found, creating it as fallback',
        );
        role = await tx.role.create({
          data: {
            code: 'TENANT_ADMIN',
            name: 'Tenant Admin',
            description:
              'The business owner or operations manager of a specific tenant',
          },
        });
      }

      // 4.4. Create User
      const user = await tx.user.create({
        data: {
          tenantId: tenant.id,
          email,
          passwordHash,
          fullName,
          status: 'ACTIVE',
        },
      });

      // 4.5. Assign TENANT_ADMIN role
      await tx.userRole.create({
        data: {
          userId: user.id,
          roleId: role.id,
          tenantId: tenant.id,
        },
      });

      return {
        tenantId: tenant.id,
        userId: user.id,
        tenantSlug: tenant.slug,
      };
    });

    this.logger.log(
      `Business registered: ${result.tenantSlug} (${result.tenantId})`,
    );

    return result;
  }

  /**
   * Generates a guaranteed-unique workspace slug.
   * If the base slug already exists, automatically appends an incremental suffix (-1, -2...).
   */
  private async generateUniqueSlug(companyName: string): Promise<string> {
    const rawSlug = this.generateSlug(companyName);
    const baseSlug = rawSlug || 'workspace';

    const existingTenants = await this.prisma.tenant.findMany({
      where: {
        slug: {
          startsWith: baseSlug,
        },
      },
      select: { slug: true },
    });

    const slugSet = new Set(existingTenants.map((t) => t.slug));
    if (!slugSet.has(baseSlug)) {
      return baseSlug;
    }

    let counter = 1;
    while (slugSet.has(`${baseSlug}-${counter}`)) {
      counter++;
    }

    return `${baseSlug}-${counter}`;
  }

  /**
   * Generate URL-safe slug from company name.
   * Handles Vietnamese diacritics and special characters.
   */
  private generateSlug(companyName: string): string {
    return companyName
      .toLowerCase()
      .trim()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '') // Remove diacritics
      .replace(/đ/g, 'd')
      .replace(/[^a-z0-9\s-]/g, '') // Remove special characters
      .replace(/\s+/g, '-') // Replace spaces with hyphens
      .replace(/-+/g, '-') // Remove consecutive hyphens
      .replace(/^-+|-+$/g, ''); // Trim hyphens from start/end
  }
}
