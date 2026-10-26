# @orca/allocation

Nx tags: `type:feature`, `scope:allocation`

Chọn kho xuất theo tồn kho thực, sinh đơn con khi hàng nằm rải rác, đẩy đơn con vào hàng đợi, phân bổ lại COD theo tỷ lệ, lưu vết lý do quyết định. Ánh xạ FE-25 → FE-29.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

Luồng Sprint 5, API, nguồn SRS/Jira, cấu hình và cách kiểm thử trên DB dùng một lần:
[SPRINT5-ALLOCATION-PICKING.md](../../docs/SPRINT5-ALLOCATION-PICKING.md).
