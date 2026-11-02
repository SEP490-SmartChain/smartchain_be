# apps/mock3pl

Nx tags: `type:app`, `scope:mock`

For manual warehouse/cancellation UAT, start the simulator with
`MOCK_AUTO_TRACKING=false`. New labels remain `CREATED`, with no automatic
tracking events; the delivery/callback timer is disabled, including consumption
of previously queued events. Booking, lookup, cancellation and fault injection
remain available. This is a test mode, not evidence of carrier pickup or delivery.
Existing shipment states are never reset or rewound. Restart with
`MOCK_AUTO_TRACKING=true` (the compatible default) for timed tracking demos;
labels created in manual mode have no queued tracking events to replay.

Giả lập 3PL có fault injection, dùng để chứng minh cơ chế Retry / Circuit Breaker / Fallback trong dev và test. Không thuộc package diagram production.
Normalized v1 ở `/mock3pl/v1`; console `/mock3pl/console`, Swagger `/mock3pl/docs`, PORT 3100. Redis riêng và x-mock-token bắt buộc; không production carrier adapter. Contract/config/demos/test ở `docs/SS-1241-SS-1246-SPRINT4-HANDOFF.md` trong root BE. Real Redis harness: `node apps/mock3pl/tests/redis-contract.mjs` sau build, cần Docker Engine.

`MOCK_HOST` optionally controls the bind host; completion acceptance sets it to
127.0.0.1. `GET /mock3pl/v1/tracking/:waybill?scenarioId=...` returns only the
registered scenario's committed normalized status and source time, under the
existing x-mock-token guard. It does not confirm ORCA warehouse receipt.
