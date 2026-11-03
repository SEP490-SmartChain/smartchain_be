# @orca/rules

Nx tags: `type:feature`, `scope:rules`

`RulesModule` export `RuleEngine.evaluate(type, facts)` cho ALLOCATION/CARRIER và trả
`RuleEvaluation | null`. SS-1085 hiện thực evaluator thuần: kiểm tra snapshot/đơn vị
dữ liệu, IF/THEN, seller exception, priority và ID ổn định theo BR-25. Kết quả chứa
action bất biến, rule ID và version; không có rule khớp thì trả `null`.

`facts.rules` là snapshot phiên bản có hiệu lực do server tải, `facts.tenantId` là
seller đã xác thực. Không bind rule hoặc tenant từ HTTP input của seller. SS-1084 bổ sung `RulesService`
quản lý draft, publish/disable/rollback, reorder và immutable Redis AST cache; mọi request
đọc pointer và scope mới nhất từ PostgreSQL. Simulator và UI là các task riêng; evaluator
không thực hiện reservation, rating hay booking.

API composition root dùng `RulesModule.register({imports: [CatalogModule]})` để cung cấp
metadata kho/service cho publication validation. Worker không tự nhận quyền SYSTEM từ module.
Contract, lifecycle draft/published và kiểm thử PostgreSQL/RLS: [SS-1084](../../docs/SS-1084-RULE-CONFIGURATION.md).

SS-1089 exposes read-only synthetic policy simulation and exact saved-version
preview through `RulesService.simulate`. The carrier chain contains active metadata.
Optional mock snapshots use allocation/rating-owned pure ports for warehouse,
FEFO, split/COD and freight calculations. No live stock/tariff lookup or mutation
authority is added. Without a snapshot, projections remain explicitly pending.
API, role and side-effect contract: [SS-1089 / SS-1091](../../docs/SS-1089-RULE-SIMULATOR.md).

Kiểm thử: `npm exec nx -- run rules:test --runInBand --coverage`.
Benchmark compiled code với 50 active rules: `npm exec nx -- run rules:benchmark`.
Chi tiết contract, giới hạn và traceability: [SS-1085](../../docs/SS-1085-RULE-EVALUATOR.md).

Chi tiết: [Sprint 3](../../docs/SS-1047-INBOUND-RULES-CONTRACTS.md). Ranh giới package theo `eslint.config.mjs`; import chéo qua public index.
