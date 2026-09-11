import { PrismaClient } from '@prisma/client';
import { argon2id, hash } from 'argon2';

async function main() {
  const nodeEnv = process.env['NODE_ENV'] || 'development';
  const isProduction = nodeEnv === 'production';
  const forceFlag = process.argv.includes('--force-production');

  if (isProduction && !forceFlag) {
    console.error(
      '❌ LỖI BẢO MẬT: Không thể chạy seed script trên môi trường production mà không có cờ --force-production.',
    );
    process.exit(1);
  }

  const rawEmail = process.env['PLATFORM_ADMIN_EMAIL'];
  const password = process.env['PLATFORM_ADMIN_PASSWORD'];
  const fullName =
    process.env['PLATFORM_ADMIN_NAME']?.trim() || 'Super Administrator';

  if (!rawEmail || !password) {
    console.error(
      '❌ LỖI THIẾU THÔNG TIN: Bắt buộc phải cung cấp PLATFORM_ADMIN_EMAIL và PLATFORM_ADMIN_PASSWORD.',
    );
    console.error(
      'Ví dụ sử dụng:\n  PLATFORM_ADMIN_EMAIL="admin@company.com" PLATFORM_ADMIN_PASSWORD="YourStrongPassword!" npx ts-node scripts/seed-platform-admin.ts',
    );
    process.exit(1);
  }

  if (password.length < 8) {
    console.error('❌ LỖI: PLATFORM_ADMIN_PASSWORD phải có ít nhất 8 ký tự.');
    process.exit(1);
  }

  const email = rawEmail.trim().toLowerCase();
  const prisma = new PrismaClient();

  try {
    const existing = await prisma.platformUser.findUnique({
      where: { email },
    });

    if (existing) {
      console.log(`ℹ️ Tài khoản Platform Admin đã tồn tại: ${email}`);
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
      `✅ Khởi tạo tài khoản Platform Admin thành công: ${user.email} (ID: ${user.id})`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌ Lỗi không mong muốn khi khởi tạo Platform Admin:', err);
  process.exit(1);
});
