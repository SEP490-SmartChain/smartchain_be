# @smartchain/rules

Nx tags: `type:feature`, `scope:rules`

Rule Engine động: rule JSON IF-THEN, xếp ưu tiên, versioning và rollback, Rule Simulator, cấu hình tách đơn, vùng cấm giao, chuỗi fallback. Ánh xạ FE-16 → FE-21.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
