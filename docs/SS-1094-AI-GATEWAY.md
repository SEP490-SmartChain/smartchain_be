# SS-1094 — optional packaging inference gateway

Scope: Jira SS-1094, the internal gateway foundation for UC-158 in SRS
§3.17.2. The gateway lives in `platform`; Mongo infrastructure lives in `db`.
No new dependency, PostgreSQL migration, public endpoint or permission grant.

## Operation

- `AiGatewayModule` exports `AiGatewayService.readPackaging`. Platform imports it;
  the receiving composition root can import it for SS-1095.
- `AI_ENABLED=false` by default. Disabled calls return `DISABLED` and do not
  connect this gateway to Redis, MongoDB or Claude.
- Enabling requires a server-only `ANTHROPIC_API_KEY` and a reviewed exact
  `AI_MODEL`. There is no default, client-selected or fallback model. The returned
  provider model must equal the configured ID; use a pinned ID rather than an alias.
- The server accepts one already authorized JPEG/PNG/WebP image, 12 bytes–4 MiB.
  It checks magic bytes and copies the input before awaiting dependencies. This
  check does not replace storage verification, decoding or authorization by the
  receiving caller.
- The only egress origin is `https://api.anthropic.com/v1/messages`, with redirects
  disabled. Only image bytes and a fixed packaging prompt are sent. Internal IDs,
  inventory, prices, actor data and client prompts are not included.
- The request and response stream share `AI_TIMEOUT_MS` (default 10 seconds,
  API startup range 1–30 seconds), 512 output tokens and a 32 KiB response cap.
  No tools or automatic retry. Provider errors/refusals/truncation/malformed
  results return manual fallback without raw upstream errors.
- The result is only `PENDING`, with `requiresHumanReview=true`, raw visible lot/
  expiry text and a bounded model confidence. Text is never a validated date or
  proof of correctness; ambiguous date text remains unchanged. No acceptance,
  stock, QC, lot, financial or outbox mutation is performed.

## Quota and logs

`AI_DAILY_REQUEST_LIMIT` defaults to 100 (range 1–10,000). It is a conservative
**platform-wide request ceiling**, shared across API replicas in Redis, not a
seller billing entitlement. A Lua operation uses Redis time, a UTC-day bucket and
expiry at the next UTC midnight. Failed/uncertain provider attempts still count;
there is no refund or automatic retry. Redis failure fails closed for optional AI.
Changing this ceiling requires controlled server configuration; clients cannot
override it. Use the same Redis database for every API replica.
Operators must preserve the quota store across restarts and avoid evicting its
keys; losing Redis counters resets the ceiling. This cap is not a financial
ledger or a replacement for provider account spending limits.

Mongo collection `ai_inference_logs` is append-only through the store. It records
STARTED before provider egress, then a distinct FINISHED record with the same
inference ID. `(inference_id, phase)` is unique. Metadata consists of server
context IDs/version, purpose, configured model/prompt version, safe outcome code,
duration and token counts. No image, prompt, extracted text, API key, URL or raw
error is persisted. The schema rejects undeclared fields. Operational access and
retention belong to Mongo administration; no log/history endpoint is exposed.

Mongo failure before STARTED prevents egress. Failure to acknowledge FINISHED
discards the suggestion, preserving manual entry. A surviving STARTED without
FINISHED means the outcome is uncertain; it must not trigger an automatic repeat.
The store uses its own lazy, bounded connection and closes only that connection.

## Required receiving integration — SS-1095

This PR does **not** complete SS-1093 or add an AI button to the receiving UI.
The caller must first verify the authenticated Warehouse Staff identity, current
warehouse assignment, seller/receiving ownership, open task state, current record
version and image ownership/verified private storage bytes. The context passed to
the gateway is an internal server contract, never a body supplied by a client.
The gateway is not an authorization boundary and has no HTTP route.

After inference, recheck current scope/version before displaying or accepting it.
Persist a pending suggestion/evidence link as required by the receiving contract.
The user must explicitly verify the physical package and accept individual fields;
the existing normal receiving/shelf-life validation must still run. Disabled,
quota-limited or unavailable AI must leave manual receiving usable. Do not grant
Warehouse Staff generic `ai_suggestions` access: current generic AI RLS does not
provide that grant. Add narrowly scoped, tested UC-158 policies with the receiving
integration rather than broadening other optional AI actions.

## Verification

```sh
npm exec nx -- run-many -t test -p platform db --runInBand
node scripts/run-ai-gateway-tests.mjs
npm run check:local
```

The disposable runner requires cached `mongo:7` and `redis:7-alpine` images. It
creates fresh containers with memory/CPU caps and ephemeral loopback ports, uses
only synthetic images/keys and mocked provider HTTP, and removes both on exit.
It does not read `.env`, use an existing database or call Claude. Integration
tests cover a shared quota under concurrent calls from two gateway instances,
UTC bucket TTL, durable two-phase logs, unique terminal evidence and quota
consumption on failures. Default unit runs skip these database tests explicitly;
a skipped suite is not integration evidence.

Real provider credentials/model availability, image extraction quality and the
receiving UI are not verified by synthetic tests. Enable only after the receiving
authorization and manual-fallback integration has been completed and reviewed.

Provider contract references:
[Messages](https://platform.claude.com/docs/en/api/messages),
[Vision](https://platform.claude.com/docs/en/build-with-claude/vision).
