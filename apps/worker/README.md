# apps/worker

Nx tags: `type:app`, `scope:worker`

Composition root bất đồng bộ. Tiêu thụ job BullMQ và chạy allocation, rating, dispatch, retry với exponential backoff, circuit breaker, carrier fallback, chuẩn hoá tracking, xử lý luồng đối soát và phát domain event ra ngoài. Đây là **tiến trình duy nhất gọi API 3PL**.
