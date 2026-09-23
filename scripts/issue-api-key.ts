import { PrismaClient } from '@prisma/client';

import { issueApiKey } from '../packages/iam/src/lib/adapters/api-key-codec';
import {
  API_KEY_SCOPES,
  isApiKeyScope,
} from '../packages/iam/src/lib/domain/api-key.types';

/**
 * Cấp API key cho Sales Channel System (ERP/POS/website) của một tenant.
 * Chưa có màn hình quản lý API key trong SRS; script này phục vụ dev/demo và
 * vận hành thủ công. Key nguyên văn chỉ in ra đúng một lần, DB chỉ lưu hash.
 */
async function main() {
  const isProduction =
    (process.env['NODE_ENV'] || 'development') === 'production';
  if (isProduction && !process.argv.includes('--force-production')) {
    console.error(
      '❌ LỖI BẢO MẬT: Không thể cấp API key trên production mà không có cờ --force-production.',
    );
    process.exit(1);
  }

  const tenantSlug = process.env['TENANT_SLUG']?.trim();
  const name = process.env['API_KEY_NAME']?.trim();
  if (!tenantSlug || !name) {
    console.error(
      '❌ LỖI THIẾU THÔNG TIN: Bắt buộc phải cung cấp TENANT_SLUG và API_KEY_NAME.',
    );
    console.error(
      'Ví dụ sử dụng:\n  TENANT_SLUG="acme-logistics" API_KEY_NAME="Odoo Production" npx ts-node scripts/issue-api-key.ts',
    );
    process.exit(1);
  }

  const scopes = (process.env['API_KEY_SCOPES'] ?? 'catalog:write')
    .split(',')
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
  const unknownScopes = scopes.filter((scope) => !isApiKeyScope(scope));
  if (scopes.length === 0 || unknownScopes.length > 0) {
    console.error(
      `❌ LỖI: API_KEY_SCOPES chỉ nhận ${API_KEY_SCOPES.join(', ')}; giá trị không hợp lệ: ${unknownScopes.join(', ') || '(trống)'}.`,
    );
    process.exit(1);
  }

  const rawExpiresAt = process.env['API_KEY_EXPIRES_AT']?.trim();
  const expiresAt = rawExpiresAt ? new Date(rawExpiresAt) : null;
  if (expiresAt !== null && Number.isNaN(expiresAt.getTime())) {
    console.error('❌ LỖI: API_KEY_EXPIRES_AT phải là thời điểm ISO 8601.');
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    const tenant = await prisma.tenant.findFirst({
      where: { slug: tenantSlug, deletedAt: null },
      select: { id: true, status: true },
    });
    if (!tenant) {
      console.error(`❌ LỖI: Không tìm thấy tenant có slug "${tenantSlug}".`);
      process.exit(1);
    }

    const issued = issueApiKey();
    const created = await prisma.$transaction(async (tx) => {
      // tenant_api_keys bật FORCE RLS: chỉ ghi được khi đặt đúng tenant context.
      await tx.$executeRaw`SELECT set_config('app.current_tenant', ${tenant.id}, true)`;
      return tx.tenantApiKey.create({
        data: {
          tenantId: tenant.id,
          name,
          keyPrefix: issued.keyPrefix,
          keyHash: issued.keyHash,
          scopes,
          expiresAt,
        },
        select: { id: true },
      });
    });

    console.log(
      `✅ Đã cấp API key "${name}" (ID: ${created.id}) cho tenant ${tenantSlug}, scopes: ${scopes.join(', ')}.`,
    );
    if (tenant.status !== 'ACTIVE') {
      console.warn(
        `⚠️ Tenant đang ở trạng thái ${tenant.status}; key sẽ bị từ chối (403) cho tới khi tenant được kích hoạt lại.`,
      );
    }
    console.log(
      '\nLưu key này ngay — SmartChain chỉ lưu bản băm nên sẽ không hiển thị lại:\n',
    );
    console.log(issued.rawKey);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌ Lỗi không mong muốn khi cấp API key:', err);
  process.exit(1);
});
