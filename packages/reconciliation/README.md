# @smartchain/reconciliation

Nx tags: `type:feature`, `scope:reconciliation`

Tải file quyết toán 3PL, xử lý theo stream để tạo lô đối soát, đối chiếu vận đơn, gắn cờ Matched / Overcharged / Undercharged, ticket khiếu nại, xuất báo cáo. Ánh xạ FE-41 → FE-46.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
