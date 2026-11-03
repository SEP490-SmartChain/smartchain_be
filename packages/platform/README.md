# @orca/platform

Nx tags: `type:feature`, `scope:platform`

Dashboard vận hành và audit: sản lượng đơn, phân bổ hãng, hiệu suất giao hàng, thất thoát cước, audit trail bất biến, log lỗi tích hợp 3PL. Đọc projection thẳng qua db, không gọi service của module domain. Ánh xạ FE-47 → FE-52.

SS-1094 adds an internal optional packaging-image AI gateway with a shared daily
quota and metadata-only inference logs. It defaults to disabled and does not
change receiving data. See [gateway contract and SS-1095 boundary](../../docs/SS-1094-AI-GATEWAY.md).

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

SS-1029 adds role-scoped read projections for current ORCA UC-147–154 (FE-53/54).
Controllers authenticate in `api`; this package reads only the permitted fields
through transaction-local report actions and live PostgreSQL RLS. It does not
import IAM, billing or operational domain packages. The introductory FE-47–52
mapping above is historical, not the current UC authority.
See [report contracts, metric definitions and upstream gaps](../../docs/SS-1029-ROLE-REPORTS.md).
Run `node scripts/run-report-tests.mjs` for isolated real PostgreSQL/Mongo/Redis
integration; `platform:reports-integration` is separate from the normal unit suite.
