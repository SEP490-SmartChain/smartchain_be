# @smartchain/rating

Nx tags: `type:feature`, `scope:rating`

ORCA internal rating: actual/volumetric weight, service eligibility, purchase-only rate cards và seller tariffs riêng theo contract/version. Mỗi parcel tính riêng; Redis versioned cache; không gọi hãng để lấy giá và không post phí trong preview. Report3 UC-94/95/118/119. Contract/rollout/test ở `docs/SS-1241-SS-1246-SPRINT4-HANDOFF.md` trong repo BE.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
