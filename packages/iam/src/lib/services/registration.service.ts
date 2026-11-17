import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import { PrismaService } from '@orca/db';

import { PasswordHasher } from '../adapters/password-hasher';
import {
  companyNameAlreadyTaken,
  emailAlreadyTaken,
  emailNotVerified,
  taxIdAlreadyTaken,
} from '../domain/auth.errors';
import type {
  RegisterBusinessDto,
  RegisterBusinessResponseData,
} from '../dto/register.dto';
import { EmailVerificationService } from './email-verification.service';

@Injectable()
export class RegistrationService {
  private readonly logger = new Logger(RegistrationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwords: PasswordHasher,
    private readonly verificationService: EmailVerificationService,
  ) {}

  /**
   * Registers a new business workspace and its initial tenant administrator account (Self-Service SaaS).
   *
   * Enforces pre-registration email verification via OTP.
   * Creates Tenant, initial User (including phone), TenantSettings (company phone, taxId), and assigns the SELLER_OWNER role.
   * Enforces one active email per workspace registration.
   */
  async registerBusiness(
    dto: RegisterBusinessDto,
  ): Promise<RegisterBusinessResponseData> {
    const { fullName, email, phone, companyName, taxId, password } = dto;

    // 0. Ensure email has been pre-verified via OTP
    const isVerified = await this.verificationService.isEmailVerified(email);
    if (!isVerified) {
      throw emailNotVerified();
    }

    // 1. Generate slug and ensure company name / workspace slug is unique
    const rawSlug = this.generateSlug(companyName);
    const slug = rawSlug || 'workspace';

    const existingTenant = await this.prisma.tenant.findUnique({
      where: { slug },
    });

    if (existingTenant) {
      throw companyNameAlreadyTaken();
    }

    // 2. If taxId is provided, check uniqueness across active tenants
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

    // 3. Hash password via shared PasswordHasher adapter
    const passwordHash = await this.passwords.hash(password);

    // 4. Transaction: Verify Email Not Taken → Create Tenant → TenantSetting → Role fallback → User → UserRole
    const result = await this.prisma.$transaction(async (tx) => {
      // 4.0. Concurrency control & enforce 1 email = 1 workspace rule
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'reg:' + email.toLowerCase()}))`;
      await tx.$executeRaw`SELECT set_config('app.login_email', ${email.toLowerCase()}, true)`;
      const existingUser = await tx.user.findFirst({
        where: {
          email: { equals: email, mode: 'insensitive' },
          deletedAt: null,
        },
        select: { id: true },
      });

      if (existingUser) {
        throw emailAlreadyTaken();
      }

      // 4.1. Create Tenant
      const tenant = await tx.tenant
        .create({
          data: {
            id: randomUUID(),
            name: companyName,
            slug,
            status: 'ACTIVE',
          },
        })
        .catch((error: unknown) => {
          if (
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2002' &&
            Array.isArray(error.meta?.['target']) &&
            error.meta['target'].includes('slug')
          ) {
            throw companyNameAlreadyTaken();
          }
          throw error;
        });

      // Set PostgreSQL RLS context for subsequent table inserts
      await tx.$executeRaw`SELECT set_config('app.current_tenant', ${tenant.id}, true)`;

      // 4.2. Save company contact phone and taxId to TenantSetting
      await tx.tenantSetting.createMany({
        data: [
          {
            id: randomUUID(),
            tenantId: tenant.id,
            key: 'COMPANY_PHONE',
            value: phone,
          },
          ...(sanitizedTaxId
            ? [
                {
                  id: randomUUID(),
                  tenantId: tenant.id,
                  key: 'COMPANY_TAX_ID',
                  value: sanitizedTaxId,
                },
              ]
            : []),
        ],
      });

      // 4.3. Ensure SELLER_OWNER role exists (fallback if seed hasn't run)
      let role = await tx.role.findUnique({
        where: { code: 'SELLER_OWNER' },
      });

      if (!role) {
        this.logger.warn(
          'Role SELLER_OWNER not found, creating it as fallback',
        );
        role = await tx.role.create({
          data: {
            id: randomUUID(),
            code: 'SELLER_OWNER',
            name: 'Seller Owner',
            description: 'The owner of a seller tenant workspace',
          },
        });
      }

      // 4.4. Create User
      const user = await tx.user.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          email,
          passwordHash,
          fullName,
          phone,
          emailVerifiedAt: new Date(),
          status: 'ACTIVE',
        },
      });

      // 4.5. Assign SELLER_OWNER role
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

    // 5. Consume verified email status (prevent replay attacks)
    await this.verificationService.consumeVerifiedEmail(email);

    this.logger.log(
      `Business registered: ${result.tenantSlug} (${result.tenantId})`,
    );

    return result;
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
