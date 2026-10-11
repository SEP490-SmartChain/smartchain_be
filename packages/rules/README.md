# @smartchain/rules

Nx tags: `type:feature`, `scope:rules`

`RulesModule` export `RuleEngine.evaluate(type, facts)` cho ALLOCATION/CARRIER và trả
`RuleEvaluation | null`. SS-1085 hiện thực evaluator thuần: kiểm tra snapshot/đơn vị
dữ liệu, IF/THEN, seller exception, priority và ID ổn định theo BR-25. Kết quả chứa
action bất biến, rule ID và version; không có rule khớp thì trả `null`.

`facts.rules` là snapshot phiên bản có hiệu lực do server tải, `facts.tenantId` là
seller đã xác thực. Không bind rule hoặc tenant từ HTTP input của seller. Loader,
CRUD/version activation, Redis cache, simulator và UI là các task riêng; evaluator
không thực hiện reservation, rating hay booking.

Kiểm thử: `npm exec nx -- run rules:test --runInBand --coverage`.
Benchmark compiled code với 50 active rules: `npm exec nx -- run rules:benchmark`.
Chi tiết contract, giới hạn và traceability: [SS-1085](../../docs/SS-1085-RULE-EVALUATOR.md).

Chi tiết: [Sprint 3](../../docs/SS-1047-INBOUND-RULES-CONTRACTS.md). Ranh giới package theo `eslint.config.mjs`; import chéo qua public index.
