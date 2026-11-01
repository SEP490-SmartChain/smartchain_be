# apps/mock3pl

Nx tags: `type:app`, `scope:mock`

Giả lập 3PL có fault injection, dùng để chứng minh cơ chế Retry / Circuit Breaker / Fallback trong dev và test. Không thuộc package diagram production.
Normalized v1 ở `/mock3pl/v1`; console `/mock3pl/console`, Swagger `/mock3pl/docs`, PORT 3100. Redis riêng và x-mock-token bắt buộc; không production carrier adapter. Contract/config/demos/test ở `docs/SS-1241-SS-1246-SPRINT4-HANDOFF.md` trong root BE. Real Redis harness: `node apps/mock3pl/tests/redis-contract.mjs` sau build, cần Docker Engine.

`MOCK_HOST` optionally controls the bind host; completion acceptance sets it to
127.0.0.1. `GET /mock3pl/v1/tracking/:waybill?scenarioId=...` returns only the
registered scenario's committed normalized status and source time, under the
existing x-mock-token guard. It does not confirm ORCA warehouse receipt.
