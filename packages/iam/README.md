# @smartchain/iam

Nx tags: `type:feature`, `scope:iam`

Tenant, người dùng, vai trò, quyền RBAC, phiên đăng nhập, xác thực email, Super Admin console, cấu hình webhook đầu ra, đo lường tài nguyên theo tenant. Ánh xạ FE-01 → FE-07.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
