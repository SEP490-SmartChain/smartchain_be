import { Injectable, Logger } from '@nestjs/common';
import { I18nContext } from 'nestjs-i18n';
import * as argon2 from 'argon2';

import { ApplicationError } from '@smartchain/shared';
import { PrismaService } from '@smartchain/db';

import {
  RegisterBusinessDto,
  type RegisterBusinessResponseData,
} from '../dto/register.dto';

@Injectable()
export class RegistrationService {
  private readonly logger = new Logger(RegistrationService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Đăng ký tài khoản doanh nghiệp mới (Self-Service SaaS).
   *
   * Tạo Tenant, User, TenantSetting (phone, taxId), và gán role TENANT_OWNER.
   * Cho phép cross-tenant email (cùng email có thể đăng ký nhiều tenant khác nhau).
   */
  async registerBusiness(
    dto: RegisterBusinessDto,
  ): Promise<RegisterBusinessResponseData> {
    const { fullName, email, phone, companyName, taxId, password } = dto;

    // 1. Sanitize & Slugify company name
    const slug = this.generateSlug(companyName);

    // 2. Check slug uniqueness
    const existingTenant = await this.prisma.tenant.findUnique({
      where: { slug },
    });

    if (existingTenant) {
      const i18n = I18nContext.current();
      const message = i18n
        ? i18n.t('validation.SLUG_ALREADY_TAKEN', { args: { companyName } })
        : `Company name "${companyName}" is already taken.`;

      throw new ApplicationError({
        category: 'CONFLICT',
        code: 'IAM.SLUG_ALREADY_TAKEN',
        message: message as string,
      });
    }

    // 3. Hash password
    const passwordHash = await argon2.hash(password);

    // 4. Transaction: Create Tenant → TenantSetting → User → Role → UserRole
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
          ...(taxId
            ? [
                {
                  tenantId: tenant.id,
                  key: 'COMPANY_TAX_ID',
                  value: taxId,
                },
              ]
            : []),
        ],
      });

      // 4.3. Ensure TENANT_ADMIN role exists
      let role = await tx.role.findUnique({
        where: { code: 'TENANT_ADMIN' },
      });

      if (!role) {
        this.logger.warn('Role TENANT_ADMIN not found, creating it');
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

      // 4.5. Assign TENANT_OWNER role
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
      `Business registered successfully: ${result.tenantSlug} (${result.tenantId})`,
    );

    return result;
  }

  /**
   * Generate URL-safe slug from company name.
   * Converts to lowercase, removes special chars, replaces spaces with hyphens.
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
