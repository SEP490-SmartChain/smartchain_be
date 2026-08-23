# @smartchain/inventory

Nx tags: `type:feature`, `scope:inventory`

Tồn kho đa điểm thời gian thực, đồng bộ tồn từ ERP/WMS, giữ chỗ nguyên tử bằng pessimistic locking, cập nhật sổ cái khi giao thành công hoặc huỷ. Ánh xạ FE-12 → FE-15.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
