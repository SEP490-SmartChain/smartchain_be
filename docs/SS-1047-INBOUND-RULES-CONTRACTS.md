# SS-1047 — Inbound and Rules contracts

Sprint 3 provides the persistence and public interfaces for later receiving and routing work.

- Existing `InboundShipment`, `InboundLine`, `ReceivingRecord` and `PutawayTask` are exported as the sprint's ASN, ASN line, receipt line and putaway contracts.
- `InboundReceipt` and `InboundDiscrepancy` add durable operation references, seller/warehouse foreign keys, receipt provenance, state checks and actor/RLS checks. Physical receiving, QC approval and putaway orchestration are separate later work.
- `RuleEngine.evaluate('ALLOCATION' | 'CARRIER', facts)` is injectable and returns `RuleEvaluation | null`. The Sprint 3 stub returns `null` without changing facts; IF/THEN execution is deferred as specified by SS-1049.
- `PrismaService.withOrcaActor` validates human actor context and delegates to the existing worker-aware transaction helper. It does not grant SYSTEM access to the application database role.

Tests: `npm exec nx -- run-many -t test -p db,rules`; disposable PostgreSQL/RLS tests: `sh packages/db/prisma/tests/run-context-postgres.sh`. The latter creates its own local container with synthetic fixtures and removes it afterwards. Do not run migrations against a project database for this verification.

The evaluator stub above describes the Sprint 3 delivery. [SS-1085](SS-1085-RULE-EVALUATOR.md)
subsequently implements condition evaluation and BR-25 ordering with the same two-argument
public method. Configuration loading/activation and the simulator remain separate work.
