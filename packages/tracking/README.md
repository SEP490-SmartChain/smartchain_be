# @smartchain/tracking

Nx tags: `type:feature`, `scope:tracking`

Tiếp nhận webhook 3PL idempotent (HMAC), chuẩn hoá trạng thái giữa các hãng, tổng hợp trạng thái đơn cha, timeline hành trình, cảnh báo vi phạm SLA. Ánh xạ FE-37 → FE-40.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
