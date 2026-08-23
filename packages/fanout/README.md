# @smartchain/fanout

Nx tags: `type:feature`, `scope:fanout`

Phát domain event ra ngoài qua endpoint đăng ký chung (webhook tới ERP của tenant, kênh thông báo). Không biết ai là subscriber; chỉ phụ thuộc hợp đồng domain event trong shared.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
