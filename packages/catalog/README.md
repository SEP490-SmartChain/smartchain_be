# @smartchain/catalog

Nx tags: `type:feature`, `scope:catalog`

Master data của tenant: kho logic, SKU (kích thước, trọng lượng quy đổi), hãng vận chuyển, bảng giá hợp đồng, credential 3PL theo mô hình BYOA (AES-256 at rest) và ping-test kết nối. Ánh xạ FE-08 → FE-11.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
