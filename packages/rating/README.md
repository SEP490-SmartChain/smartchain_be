# @orca/rating

Nx tags: `type:feature`, `scope:rating`

ORCA internal rating: actual/volumetric weight, service eligibility, purchase-only rate cards và seller tariffs riêng theo contract/version. Mỗi parcel tính riêng; Redis versioned cache; không gọi hãng để lấy giá và không post phí trong preview. Report3 UC-94/95/118/119. Contract/rollout/test ở `docs/SS-1241-SS-1246-SPRINT4-HANDOFF.md` trong repo BE.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.

Draft band replacement switches transaction-local RLS actions for each DELETE,
UPDATE and INSERT, keeping the authenticated actor, group lock, revision checks and
audit in the same transaction. Published versions remain immutable. Regression
coverage is in `tariff.repository.integration.spec.ts`; it requires
`ORCA_DISPOSABLE_DB=1`, `RATING_TEST_OWNER_URL` and `RATING_TEST_APP_URL` pointing
to a dedicated `*_test` database with migrations and restricted-role bootstrap.
