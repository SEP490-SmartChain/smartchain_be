# apps/mock3pl

Nx tags: `type:app`, `scope:mock`

For manual warehouse/cancellation UAT, start the simulator with
`MOCK_AUTO_TRACKING=false`. New labels remain `CREATED`, with no automatic
tracking events; automatic event consumption is disabled, including previously queued
automatic events. Explicit manual commands still send signed callbacks and retry durably. Booking, lookup, cancellation and fault injection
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

## Simulator purchase pricing (A1)

`POST /mock3pl/v1/carriers/:carrier/quote` accepts `scenarioId`, `weightGram`, string
`lengthCm/widthCm/heightCm`, integer-string `codVnd` and optional
`originProvince/destinationProvince`. It returns `chargedFeeVnd`, `codFeeVnd`,
`chargeableWeightG`, `route`, and `deliveryDays`, and creates no label. The control token
and fault injection also apply to quotes. Booking accepts the same measurements/lane and
returns the frozen `chargedFeeVnd`; lookup and CSV use the stored amount even after a
profile change. Legacy callers omitting both provinces retain the same-province lane.
Unknown province pairs use the inter-region lane, never a real carrier request.

Profile/console settings: `shippingFeeVnd` (same province), `intraRegionFeeVnd`,
`interRegionFeeVnd`, `includedWeightG`, `weightStepG`, `additionalWeightFeeVnd`,
`codFeeBasisPoints` (100 = 1%), and comma-separated `northProvinces/centralProvinces/southProvinces`.
These are simulator fixtures, not an authoritative geography registry. Defaults cover sample
provinces; configure every lane used for a demo. Chargeable grams are
`max(actual, ceil(length*width*height/6000*1000))`; additional weight and COD fee round up.
Both price calculations use integer arithmetic. Existing saved profiles inherit new defaults.

Demo: configure the same `DISPATCH_CARRIER_TRANSPORT=MOCK3PL`, `DISPATCH_MOCK3PL_URL`,
`DISPATCH_MOCK3PL_TOKEN`, and `DISPATCH_MOCK3PL_SCENARIO` in API/worker, using SANDBOX
accounts. Quote Hà Nội → Hồ Chí Minh at 1501 g, 10×10×10 cm, COD 100000 with the default
profile: quote and booking return 40000 VND. After delivery, CSV v1 reports shipping
40000 and net 60000. No GHN/GHTK quote or real credential decryption is needed by this
quote path. Existing account onboarding still follows its separate credential verification rules.

## Scenario and manual controls (A3/A4, callback v2)

Each new shipment stores its seeded `scenarioCode`: HAPPY, FAIL_THEN_OK, RETURN_3_FAILS,
REFUSED, DELAYED, LOST, DAMAGED, REWEIGH, COD_SHORT or ADDRESS_CHANGE. Profile
`scenarioCode=AUTO` uses `returnRate` and the weighted `scenarioMix`, for example
`HAPPY:7,FAIL_THEN_OK:1,REWEIGH:1,RETURN_3_FAILS:1`. Explicit booking `scenarioCode` overrides
that selection. Reweigh/address/COD effects change settlement evidence, never the booked fee.
New bookings freeze the tariff used by manual reweigh; profile edits apply to new parcels.
Legacy records without a tariff snapshot use the current profile for manual adjustments.

Under the existing control token:

- `GET /v1/shipments?scenarioId=...`: latest 100 parcels with latest event and pause state.
- `GET /v1/carriers/:carrier/directory`: two synthetic hubs and eight masked couriers per carrier.
- `POST /v1/shipments/:waybill/events`: `scenarioId`, stable `requestRef`, `eventCode`, optional
  `reasonCode/courierCode/hubCode/attempt/weightGram/codCollectedVnd`. Invalid transitions fail;
  a failure needs a reason. A repeated reference with changed input returns 409.
- `POST .../pause`: `{scenarioId,paused}`. This holds automatic events only.
- `POST .../fast-forward`: `{scenarioId,requestRef,maxSteps}` (1–12); continues the scenario.

A manual event takes control of its parcel: it cancels that parcel's outstanding automatic
steps, pauses the timer and atomically persists state plus a retryable callback command.
Resume cannot recreate cancelled steps; use Next/Fast-forward for the remaining manual journey.
HTTP 202 means queued by the simulator, not accepted or applied by ORCA. HMAC callbacks retain
bounded hub, masked courier, reason and attempt metadata. Old v1 callbacks remain supported.
LOST/DAMAGED are exception events and do not invent terminal standard statuses. Proof URLs are
supported by the callback contract but the scripts currently do not attach sample POD images.
The directory/control UI is not yet connected to manifest pickup or delivery instructions.

## Local review preview

Build with `npm exec nx -- run mock3pl:build`, then run
`node apps/mock3pl/tests/preview.mjs` from the backend root (Docker required).
It starts a new disposable Redis, binds the simulator to `127.0.0.1:3310`, and prints the
console URL/token plus a loopback callback-audit URL. No project `.env` or database is used.
The test-only receiver verifies HMAC and keeps the last 1000 unique events in memory;
it is explicitly **not the ORCA API**, and does not post business or financial data.
Stop with Ctrl+C to stop the simulator and remove its own Redis container.

In the console use token `orca-local-review`, scenario `review`, Create 5 parcels, then
Next/Fast-forward. Check HAPPY → delivered; FAIL_THEN_OK → failed attempt 1 then delivered
attempt 2; RETURN_3_FAILS → returned; REWEIGH → settlement surcharge; LOST → exception event.

## Carrier Lab console

`/mock3pl/console` now separates Operations, Scenario/Pricing and the session request journal.
After a successful connection, credentials collapse to leave room for the shipment workspace;
use Change connection to edit the token/scenario/carrier. Token values stay in memory and are
excluded from the bounded 100-request journal and browser storage. A scope change clears the
old shipment view; network failures require reconnecting before another operation.

The shipment table supports local search/status filters and derives its metrics from the loaded
carrier rows (up to the latest 100 scenario shipments). The inspector shows physical/chargeable
weight, frozen booking fee, current simulator settlement fee, masked courier and last event.
Manual event options come from the server's current `allowedEvents`, not a second UI state machine.
The CSV v1 download is enabled only when a delivered/returned parcel is loaded. This console
redesign does not add SSE, public buyer tracking or the remaining financial workflows.

Archivo 400/500/600/700 is ubuntu-latest in Latin/Latin-ext/Vietnamese subsets. The font files are
copied from the frontend's existing `@fontsource/archivo` 5.2.8 installation without modification;
SIL Open Font License is retained at `src/assets/fonts/LICENSE-Archivo.txt`. The build copies these
files to `dist/apps/mock3pl/assets/fonts`; only allowlisted font/license names are served publicly.
No external font CDN, new UI framework or production API route is used.
