#!/usr/bin/env bash
# =============================================================================
# SmartChain — sinh 4 app + 14 lib theo đúng ranh giới module trong SRS Mục 2.4
#
# Chạy từ thư mục gốc của repo (nơi có nx.json):
#   bash scripts/scaffold.sh
#
# Idempotent: project nào đã tồn tại thì bỏ qua, chạy lại nhiều lần không sao.
# =============================================================================
set -euo pipefail

[[ -f nx.json ]] || { echo "Phải chạy từ thư mục gốc repo (chỗ có nx.json)." >&2; exit 1; }

have() { [[ -d "$1" ]]; }

echo "==> Cài plugin còn thiếu"
npm i -D @nx/react @nx/vite --silent

echo "==> Cài dependency runtime"
npm i \
  @nestjs/config @nestjs/jwt @nestjs/passport @nestjs/swagger \
  @nestjs/event-emitter @nestjs/terminus @nestjs/throttler \
  passport passport-jwt class-validator class-transformer \
  bullmq ioredis @prisma/client argon2 \
  csv-parse exceljs @aws-sdk/client-s3 \
  @nestjs/mongoose mongoose \
  --silent

npm i -D prisma @swc/jest @testcontainers/postgresql testcontainers --silent

# -----------------------------------------------------------------------------
# 1. Dọn scaffolding của template gốc
# -----------------------------------------------------------------------------
echo "==> Dọn file mẫu của template"
rm -f apps/api/src/app/todos.controller.ts \
      apps/api/src/app/todos.service.ts \
      apps/api/src/app/app.service.ts \
      apps/api/src/app/app.service.spec.ts \
      apps/api/src/app/app.controller.ts \
      apps/api/src/app/app.controller.spec.ts 2>/dev/null || true

# packages/types của template chỉ chứa Todo DTO — packages/shared thay thế nó.
if have packages/types; then
  echo "    xoá packages/types (thay bằng packages/shared)"
  rm -rf packages/types
fi

# apps/api đã có sẵn từ template, chỉ cần đúng tag.
if have apps/api; then
  node -e "
    const fs=require('fs'), p='apps/api/project.json';
    const j=JSON.parse(fs.readFileSync(p,'utf8'));
    j.tags=['type:app','scope:api'];
    fs.writeFileSync(p, JSON.stringify(j,null,2)+'\n');
    console.log('    apps/api: tags ->', j.tags.join(', '));
  "
fi

# -----------------------------------------------------------------------------
# 2. Applications
# -----------------------------------------------------------------------------
echo "==> Sinh applications"

have apps/worker || npx nx g @nx/nest:application apps/worker \
  --tags="type:app,scope:worker" --unitTestRunner=jest --e2eTestRunner=none --no-interactive

have apps/mock3pl || npx nx g @nx/nest:application apps/mock3pl \
  --tags="type:app,scope:mock" --unitTestRunner=jest --e2eTestRunner=none --no-interactive

have apps/web || npx nx g @nx/react:application apps/web \
  --tags="type:app,scope:web" --bundler=vite --style=css \
  --unitTestRunner=vitest --e2eTestRunner=none --no-interactive

# -----------------------------------------------------------------------------
# 3. Libraries hạ tầng
# -----------------------------------------------------------------------------
echo "==> Sinh libraries hạ tầng"

have packages/shared || npx nx g @nx/js:library packages/shared \
  --tags="type:infra,scope:shared" --bundler=none --unitTestRunner=jest --no-interactive

have packages/db || npx nx g @nx/js:library packages/db \
  --tags="type:infra,scope:db" --bundler=none --unitTestRunner=jest --no-interactive

# -----------------------------------------------------------------------------
# 4. Libraries domain — 12 module (SRS Mục 2.4 + fanout từ Actors v1.2)
# -----------------------------------------------------------------------------
echo "==> Sinh 12 module domain"

for m in iam catalog inventory rules rating orders allocation dispatch tracking fanout reconciliation platform; do
  if have "packages/$m"; then
    echo "    packages/$m đã có, bỏ qua"
  else
    echo "    packages/$m"
    npx nx g @nx/nest:library "packages/$m" \
      --tags="type:feature,scope:$m" --unitTestRunner=jest --no-interactive
  fi
done

# -----------------------------------------------------------------------------
# 5. Prisma
# -----------------------------------------------------------------------------
echo "==> Khởi tạo Prisma"
mkdir -p packages/db/prisma
if [[ ! -f packages/db/prisma/schema.prisma ]]; then
  cat > packages/db/prisma/schema.prisma <<'PRISMA'
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider  = "postgresql"
  url       = env("DATABASE_URL")
  directUrl = env("DIRECT_DATABASE_URL")
}

// Mô hình đầy đủ: xem SRS Mục 8.
// Mọi bảng thuộc phạm vi khách thuê PHẢI có tenantId và được bật RLS bằng
// scripts/sql/00-rls-bootstrap.sql sau khi migrate.
PRISMA
  echo "    đã tạo packages/db/prisma/schema.prisma (khung rỗng)"
fi

echo ""
echo "Xong. Kiểm tra:"
echo "  npx nx graph                # phải thấy 4 app + 14 lib"
echo "  npx nx run-many -t lint     # ranh giới module phải có hiệu lực"
