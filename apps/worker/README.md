# apps/worker

Nx tags: `type:app`, `scope:worker`

Composition root bất đồng bộ. Tiêu thụ job BullMQ và chạy allocation, rating, dispatch, retry với exponential backoff, circuit breaker, carrier fallback, chuẩn hoá tracking, xử lý luồng đối soát và phát domain event ra ngoài. Đây là **tiến trình duy nhất gọi API 3PL**.

`InventoryWorkerModule` registers the reservation TTL queue. The separate
`InboundPutawayWorkerModule` registers `q.inbound.putaway` for reviewed physical
receipts; it creates OPEN tasks and bin occupancy, never stock or SELLABLE units.
Its recovery scheduler, scoped worker privileges and deployment migration are
documented in [PUTAWAY-PLANNING.md](../../packages/inventory/PUTAWAY-PLANNING.md).

`ReceiptBillingWorkerModule` converts immutable physical carton confirmations into
durable service-billing intents. Its narrowly scoped `receipt_billing` job cannot
post stock or finance; the existing BillingWorkerModule prices them. See
[SS-1073](../../docs/SS-1073-RECEIVING-BILLING.md) for retries and rollout.

## Demand forecast pilot

`DemandForecastWorkerModule` consumes the internal `predict-demand` job on
`q.ai.demand-forecast`. The job payload is `{ tenantId, productId, region,
forecastStartDate }`. An internal caller uses the registered queue and retains
the job ID to read the result. Dates use `YYYY-MM-DD` in `Asia/Ho_Chi_Minh`.

`DEMAND_FORECAST_ENABLED` defaults to `false`. When enabled, configure an
approved HTTPS `DEMAND_FORECAST_ENDPOINT`, `DEMAND_FORECAST_API_KEY` and exact
`DEMAND_FORECAST_MODEL_ID` on the worker. The provider receives 90 days of
aggregated sales and a 30-day horizon. It returns `modelVersion` and 30 forecast
points. A job returns `PREDICTED`, `DISABLED`, `INSUFFICIENT_DATA` or
`PROVIDER_UNAVAILABLE`. The last three report `FORMULA_30D` as the fallback.

The [implementation plan](../../docs/AI-FOUNDATION-IMPLEMENTATION-PLAN.md)
describes the data contract and scope. Run `node scripts/run-replenishment-tests.mjs`
from the repository root for disposable PostgreSQL and a simulated model.
