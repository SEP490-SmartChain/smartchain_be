# Sprint 4 mockchannel (SS-1174)

This separate demo storefront sends orders to WF-01 through its server. Seller API keys and the n8n webhook credential never reach the browser. It calls no ORCA database or internal service. The server binds to `127.0.0.1` and is intended for local demos.

Configure these server environment variables using your development shell or secret manager:

| Variable                       | Value                                                                                                                            |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `MOCKCHANNEL_N8N_WEBHOOK_URL`  | Trusted WF-01 production webhook URL, e.g. `http://localhost:5678/webhook/orca/mockchannel/orders`; no credentials/query in URL. |
| `MOCKCHANNEL_WEBHOOK_TOKEN`    | 16+ character random value matching the n8n Header Auth credential's `X-Mockchannel-Token`.                                      |
| `MOCKCHANNEL_ORCA_OPTIONS_URL` | Trusted ORCA `/api/v1/ingest/orders/entry-options` URL. Loads product/address names for the same seller as the workflow.         |
| `MOCKCHANNEL_ORCA_API_KEY`     | The same seller's orders:write key, stored on the server only.                                                                   |
| `MOCKCHANNEL_PORT`             | Optional port, default 2325.                                                                                                     |

Run from the BE root:

```bash
node infrastructure/mockchannel/server.mjs
```

Open `http://localhost:2325`. Choose a product, province and its ward by name; enter recipient details and quantity/price. The order code and declared value are automatic when blank. No UUID, address code or JSON is entered. Missing directories disable submission with a configuration message. Submit once; the UI keeps the same source reference for retries of unchanged content and disables duplicate clicks. Only a real ORCA 202/RECEIVED response with a UUID is displayed as accepted using the readable order code. If n8n is down or its response is invalid, the UI reports failure and retains the key for retry. Use New order after a confirmed acceptance. Refreshing loses the in-memory draft; retry from the same open page when acceptance is uncertain.

Legacy server configurations using MOCKCHANNEL_PRODUCT_ID remain accepted for transport tests, but the current selector UI requires the options endpoint and its matching seller key. Import the regenerated WF-01: it routes SKU/name payloads to `/entry` and still supports legacy UUID payloads.

Do not publish this local demo as a production storefront. For shared demonstrations, provision a deployed server and scoped authenticated ingress deliberately. See `../n8n/README.md` for credentials and workflow binding.

### Payment update — 09/10/2026

Current ORCA intake contract separates outstanding goods COD from outstanding buyer shipping. The recipient collection total is their sum when the buyer pays shipping; seller-paid shipping must have zero customer fee. This is not the carrier tariff charged to the seller. New seller templates auto-total goods when the COD cell is blank (Google may omit blank cells altogether); explicit 0 means goods already paid. Old named COD headers are accepted; for older Google sheets, enter 0 explicitly for prepaid orders because omitted empty cells do not identify a template version. The legacy technical workflow mapping remains unchanged.

The storefront offers COD, prepaid goods and partial payment; buyer shipping is conditional. Full allocation/carrier booking/reconciliation is not implemented by the intake feature. Re-import regenerated workflow exports before running updated mappings; importing JSON alone does not verify live OAuth or writeback.

## Payment snapshot

Form tách giảm giá và tiền hàng khách đã trả, cùng tổng phí ship và phí ship đã trả. Trả đủ tiền hàng bám theo tổng sau giảm; phần còn thu được tính tự động. Gửi đủ object `paymentBreakdown`; không hạ đơn giá để biểu diễn đặt cọc. Xem [bàn giao nghiệp vụ](../../docs/SPRINT4_PAYMENT_BREAKDOWN_REVIEW.md).

## Channel sync receiver (SS-1273 / SS-1317)

`POST /channel/shipment-events` and `POST /channel/stock-events` receive the projections applied by
n8n WF-07/WF-08. Both require `X-Mockchannel-Token` (same value as `MOCKCHANNEL_WEBHOOK_TOKEN`,
compared in constant time). Updates are deduplicated by `eventId`; a shipment keeps the newest
`eventTime` and a SKU keeps the highest `version`, so a late or replayed event answers
`{applied:false, reason:'STALE'|'DUPLICATE'}` with 200. `GET /channel/state` feeds the
"Đồng bộ từ ORCA" panel. State is in memory for the demo.

A local n8n container reaches the host as `host.docker.internal`; set
`MOCKCHANNEL_LISTEN_HOST=0.0.0.0` only for that demo. Order entry routes still accept only
`localhost`/`127.0.0.1` hosts.
