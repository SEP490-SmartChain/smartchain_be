# @orca/platform

Nx tags: `type:feature`, `scope:platform`

Dashboard vận hành và audit: sản lượng đơn, phân bổ hãng, hiệu suất giao hàng, thất thoát cước, audit trail bất biến, log lỗi tích hợp 3PL. Đọc projection thẳng qua db, không gọi service của module domain. Ánh xạ FE-47 → FE-52.

SS-1094 adds an internal optional packaging-image AI gateway with a shared daily
quota and metadata-only inference logs. It defaults to disabled and does not
change receiving data. See [gateway contract and SS-1095 boundary](../../docs/SS-1094-AI-GATEWAY.md).

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
