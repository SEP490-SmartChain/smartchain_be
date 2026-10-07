# @smartchain/rules

Nx tags: `type:feature`, `scope:rules`

Sprint 3 export `RuleEngine` qua `RulesModule`: `evaluate(type, facts)` nhận ALLOCATION/CARRIER và trả `RuleEvaluation | null`. Implementation hiện tại luôn trả null. RoutingRule schema đã có kind ALLOCATION/CARRIER; thực thi IF/THEN, priority, simulator, versioning và rollback chưa được triển khai trong contract stub.

Chi tiết: [Sprint 3](../../docs/SS-1047-INBOUND-RULES-CONTRACTS.md). Ranh giới package theo `eslint.config.mjs`; import chéo qua public index.
