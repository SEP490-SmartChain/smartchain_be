import { PrismaClient } from '@prisma/client';
import { argon2id, hash } from 'argon2';

async function main() {
  const prisma = new PrismaClient();
  const email = process.env['PLATFORM_ADMIN_EMAIL'] || 'admin@smartchain.vn';
  const password =
    process.env['PLATFORM_ADMIN_PASSWORD'] || 'AdminPassword123!';
  const fullName = process.env['PLATFORM_ADMIN_NAME'] || 'Super Administrator';

  try {
    const existing = await prisma.platformUser.findUnique({
      where: { email },
    });

    if (existing) {
      console.log(`Platform admin already exists: ${email}`);
      return;
    }

    const passwordHash = await hash(password, { type: argon2id });

    const user = await prisma.platformUser.create({
      data: {
        email,
        passwordHash,
        fullName,
        status: 'ACTIVE',
      },
    });

    console.log(
      `Created platform admin successfully: ${user.email} (${user.id})`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('Failed to seed platform admin:', err);
  process.exit(1);
});
