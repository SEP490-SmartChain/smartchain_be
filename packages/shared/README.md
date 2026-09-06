# @smartchain/shared

Nx tags: `type:infra`, `scope:shared`

Tầng đáy của DAG: DTO, enum, hợp đồng domain event, kiểu lỗi và định nghĩa port dùng chung cho mọi app và feature library.

Package chỉ chứa metadata i18n thuần (`messageKey`, `messageArgs`) và marker `i18nMessage()` dành
cho validation. Việc chọn ngôn ngữ và dịch message thuộc HTTP boundary trong `apps/api`.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
