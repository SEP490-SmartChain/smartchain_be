# @orca/reconciliation

Nx tags: `type:feature`, `scope:reconciliation`

Tải file quyết toán 3PL, xử lý theo stream để tạo lô đối soát, đối chiếu vận đơn, gắn cờ Matched / Overcharged / Undercharged, ticket khiếu nại, xuất báo cáo. Ánh xạ FE-41 → FE-46.

SS-1316 exports pure `normalizeCarrierRemittance` and `compareCarrierSettlement` contracts.
Integer VND strings distinguish gross COD, net carrier remittance and withheld purchase freight;
freight comparison uses the frozen purchase cost, never the seller freight tariff. Missing
independent collection evidence remains unknown; contradictory evidence is an anomaly.
These functions do not verify bank evidence, credit a ledger, upload files or complete SS-1288.
The streaming/financial orchestrator must supply verified source evidence and transaction-level
posting idempotency before any COD credit. Return freight and negative cash settlements require
explicit adjustment evidence rather than passing negative COD into this normalization contract.

Ranh giới phụ thuộc của package này được khai báo trong `eslint.config.mjs` ở
gốc repo (`@nx/enforce-module-boundaries`). Import sai chiều sẽ làm ESLint fail.
