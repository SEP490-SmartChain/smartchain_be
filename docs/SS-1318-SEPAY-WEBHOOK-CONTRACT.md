# SS-1318 — SePay bank-webhook contract (owner-delegated decision, 19/10/2026)

Resolves SRS C02 (BR-61 says HMAC-SHA512; SePay documents HMAC-SHA256). Confirmed by the business owner on 20/10/2026: SePay bank-account webhook + HMAC-SHA256, not Payment Gateway/SHA512; transfer content `ORCA <invoice no>` (letters and digits only, case-insensitive); under- and overpayment are UNMATCHED for the Accountant. Sources checked:
https://docs.sepay.vn/tich-hop-webhooks.html and
https://developer.sepay.vn/en/sepay-webhooks/xac-thuc. SePay lets the owner pick **one**
authentication method per webhook, so API key + HMAC together is not possible; this file
supersedes the earlier "API key + HMAC" wording.

## Admission (implemented)

- Endpoint `POST /api/v1/commercial/sepay/events`, public route, raw body read before parsing.
- Authentication: `X-SePay-Signature: sha256=<hex>` = HMAC-SHA256 of `{X-SePay-Timestamp}.{rawBody}`
  with `SEPAY_WEBHOOK_SECRET`; constant-time compare; no SHA512.
- Replay: signature first, then `|now - timestamp| <= 300 s`. SePay sends no nonce; none is invented.
- Idempotency: SePay `id` -> `payment_notifications(provider='SEPAY', environment, merchantRef=SEPAY_ACCOUNT_NUMBER, externalNotificationRef=id)`
  unique key; same id with a different payload hash is `COMMERCIAL.SEPAY_WEBHOOK_REPLAY_CONFLICT`.
- Only `transferType=in` for `SEPAY_ACCOUNT_NUMBER` with a positive integer VND amount is recorded;
  anything else is acknowledged and not stored.
- ACK: HTTP 200 with the standard envelope; its top-level `"success": true` satisfies SePay's check,
  so no envelope opt-out is needed. Failures return non-2xx so SePay retries (7x over 5 h).

## Matching and posting (implemented, SS-1277)

Owner convention: the transfer content contains `ORCA <invoice no>` (case-insensitive; spaces and
punctuation that banks strip are ignored, so `orca onb s6sepay 1` matches `ONB-S6SEPAY-1`).
Onboarding invoice numbers are `ONB-<uuid>`.

- SQL function `orca_sepay_post_receipt(notification_id)` (SECURITY DEFINER, callable only with the
  `SEPAY_WEBHOOK` context of that exact event) runs inside the webhook transaction.
- **POSTED** only when exactly one ISSUED ONBOARDING invoice code is found **and** the amount equals
  the invoice's outstanding obligations exactly: one `PaymentTransaction` (VERIFIED), one allocation
  per obligation (obligations -> SATISFIED), one ledger `PAYMENT` entry per account kind
  (OPERATING / DEPOSIT, source `SEPAY_RECEIPT`), one outbox event `commercial.sepay_receipt_posted`,
  and the evidence row linked and set `PROCESSED`. A replay of the same SePay id returns POSTED
  without a second effect.
- **UNMATCHED** (underpayment, overpayment, no/unknown/ambiguous code, already-settled invoice):
  nothing is posted. The evidence stays `VERIFIED` with no payment transaction; that state is the
  Accountant's UC-127 work queue. The webhook still ACKs so SePay stops retrying.
- "Invoice PAID" is expressed by all its obligations being `SATISFIED`; `InvoiceStatus` only has
  DRAFT/ISSUED and no enum was added.
- Migration `20261019100000_sepay_notification_admission`; SQL tests in `ss-1318-sepay-webhook.sql`.

## Manual match by the Accountant (implemented, UC-127)

- `GET /api/v1/commercial/sepay/unmatched?limit=&before=`: ORCA Accountant only; lists verified SePay
  evidence without a receipt (cursor = `receivedAt`).
- `POST /api/v1/commercial/sepay/unmatched/:notificationId/match` with `{ "invoiceNo": "ONB-..." }`:
  posts once like a manual bank receipt (allocate up to each obligation's outstanding amount,
  deposit portion to DEPOSIT, remainder including any overpayment to OPERATING), records the
  Accountant, links the evidence and emits `commercial.sepay_receipt_posted` for activation.
- Frontend: `/reconciliation` for ORCA Accountant shows the queue with a "Match invoice" action.
- Seller activation after a posted receipt runs in the worker (`orca_commercial_activate_next`,
  migration `20261020100000_seller_activation_worker`).

## Not implemented yet

- A redacted real SePay payload to confirm field types (`id`, `transferAmount`, null `code`).
