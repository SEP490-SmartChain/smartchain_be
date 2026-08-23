# @smartchain/dispatch

Nx tags: `type:feature`, `scope:dispatch`

Gọi API 3PL tạo vận đơn và lấy URL nhãn; retry with backoff, circuit breaker, fallback sang hãng dự phòng; đồng bộ huỷ vận đơn; console điều phối thủ công. Ánh xạ FE-32 → FE-36.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
