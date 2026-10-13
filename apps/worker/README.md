# apps/worker

Nx tags: `type:app`, `scope:worker`

Composition root bất đồng bộ. Tiêu thụ job BullMQ và chạy allocation, rating, dispatch, retry với exponential backoff, circuit breaker, carrier fallback, chuẩn hoá tracking, xử lý luồng đối soát và phát domain event ra ngoài. Đây là **tiến trình duy nhất gọi API 3PL**.

`InventoryWorkerModule` registers the reservation TTL queue. The separate
`InboundPutawayWorkerModule` registers `q.inbound.putaway` for reviewed physical
receipts; it creates OPEN tasks and bin occupancy, never stock or SELLABLE units.
Its recovery scheduler, scoped worker privileges and deployment migration are
documented in [PUTAWAY-PLANNING.md](../../packages/inventory/PUTAWAY-PLANNING.md).
