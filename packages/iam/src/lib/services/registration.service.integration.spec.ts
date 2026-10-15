import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaService } from '@orca/db';
import { PasswordHasher } from '../adapters/password-hasher';
import { EmailVerificationService } from './email-verification.service';
import { RegistrationService } from './registration.service';

function testUrl(name: string): string {
  const url = process.env[name];
  if (!url || !new URL(url).pathname.endsWith('_test')) {
    throw new Error(`${name} must use a disposable *_test database`);
  }
  return url;
}

describe('RegistrationService real PostgreSQL registration', () => {
  const owner = new PrismaClient({
    datasources: { db: { url: testUrl('AUTH_TEST_OWNER_URL') } },
  });
  const app = new PrismaService({
    datasources: { db: { url: testUrl('AUTH_TEST_APP_URL') } },
  });
  afterAll(async () => {
    await app.$disconnect();
    await owner.$disconnect();
  });

  it('creates a workspace, contact settings, user and Owner grant atomically with generated identities', async () => {
    const actor = await app.$queryRaw<
      { role: string; superuser: boolean; bypass: boolean }[]
    >`
      SELECT current_user::text AS role, rolsuper AS superuser, rolbypassrls AS bypass
      FROM pg_roles WHERE rolname=current_user`;
    expect(actor).toEqual([
      { role: 'app_user', superuser: false, bypass: false },
    ]);
    const verification = {
      isEmailVerified: jest.fn().mockResolvedValue(true),
      consumeVerifiedEmail: jest.fn().mockResolvedValue(undefined),
    };
    const passwords = new PasswordHasher();
    const service = new RegistrationService(
      app,
      passwords,
      verification as unknown as EmailVerificationService,
    );
    const tag = randomUUID();
    const email = `registration-${tag}@example.test`;
    const result = await service.registerBusiness({
      email,
      fullName: 'Synthetic Owner',
      phone: '0900000000',
      companyName: `Synthetic registration ${tag}`,
      taxId: tag,
      password: 'TestRegistration!42',
    });
    const tenant = await owner.tenant.findUniqueOrThrow({
      where: { id: result.tenantId },
    });
    const user = await owner.user.findUniqueOrThrow({
      where: { id: result.userId },
    });
    const settings = await owner.tenantSetting.findMany({
      where: { tenantId: result.tenantId },
    });
    const grants = await owner.userRole.findMany({
      where: { tenantId: result.tenantId, userId: result.userId },
      include: { role: true },
    });
    expect(tenant.slug).toBe(result.tenantSlug);
    expect(tenant.serviceStatus).toBe('PENDING_ACTIVATION');
    expect(user.tenantId).toBe(tenant.id);
    expect(user.emailVerifiedAt).not.toBeNull();
    expect(
      await passwords.verify(user.passwordHash, 'TestRegistration!42'),
    ).toBe(true);
    expect(settings.map((setting) => setting.key).sort()).toEqual([
      'COMPANY_PHONE',
      'COMPANY_TAX_ID',
    ]);
    expect(grants.map((grant) => grant.role.code)).toEqual(['SELLER_OWNER']);
    expect(verification.consumeVerifiedEmail).toHaveBeenCalledWith(email);
  });
});
