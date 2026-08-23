# @smartchain/platform

Nx tags: `type:feature`, `scope:platform`

Dashboard vận hành và audit: sản lượng đơn, phân bổ hãng, hiệu suất giao hàng, thất thoát cước, audit trail bất biến, log lỗi tích hợp 3PL. Đọc projection thẳng qua db, không gọi service của module domain. Ánh xạ FE-47 → FE-52.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
