# Receiving on the web: media and SKU policy

This change follows the user's receiving-flow requirements of 15 October 2026.
It extends UC-38/39/41 without granting new roles or posting stock from evidence.

## Receipt evidence

The new base route is
`/v1/warehouses/:warehouseId/asns/:asnId/receiving/evidence`.
GET lists evidence; POST `presign`, POST `:evidenceId/confirm`, and GET
`:evidenceId/download` use the existing `asn_evidence` read/create/update actions.
DELETE `:evidenceId` uses `asn_evidence.update` and is limited to receipt-level
media (`receiving_record_id IS NULL`) in the current round created by the current original uploader.
It is available only while the receipt and ASN are open. Counted-lot QC photos
cannot be deleted through this route because they may be referenced by an
inspection. The API first records `deleted_at`, hides the item from list, download,
confirmation and approval readiness, then removes the private object. If storage
cleanup fails, repeating the same DELETE retries idempotently, including after the
receipt later closes. A removal frees one of the ten active-media slots.
Assigned Staff uploads and confirms their own intents; assigned Manager reads.
Every request rechecks the warehouse, ASN, receipt and actor. An evidence ID from
another receipt is rejected even when both receipts have the same warehouse.
The list projection includes a server-derived `canDelete` hint for the original
uploader; the API still rechecks ownership and state on DELETE.

Session evidence exists immediately after arrival, before any count or product lot.
It remains available for a zero count and while the open ASN is in DISCREPANCY.
An optional immutable `note` (at most 1,000 characters) records observations such
as unreadable dates, damaged packaging or an empty package. A note does not waive
required dates or approve goods. Missing dates block count submission; Staff can
save the packaging evidence and note while the data is resolved.

JPEG/PNG/WebP remain limited to 5 MiB. Receipt-level MP4/WebM are limited to
50 MiB. There are at most ten active intents per receipt target and receiving round, including pending
intents. The old counted-lot photo routes retain their image-only 5 MiB contract;
damage QC still requires a verified photo associated with the affected lot.

Presign binds the exact MIME, length and SHA-256. Confirmation checks object
metadata, bytes, checksum and image/container signature. This is not a full media
decoder. MP4 requires an MP4-compatible ftyp brand; WebM requires EBML/WebM markers.
The bucket stays private. Existing signature expiry, credential-free browser PUT,
immutable metadata, original-uploader confirmation and stable retry keys remain.
Storage verification uses a bounded 60-second timeout for the larger media limit.

At least one verified receipt or lot evidence item is required for Manager
APPROVE, including zero receipts. Review readiness exposes `EVIDENCE_REQUIRED`.
The service and a database trigger enforce the requirement. RETURN starts the
next receiving round: new receipt media, fresh counts (including zero), new QC
and new discrepancy reports are required. Prior evidence is immutable history.
The receiving projection exposes `receivingRound` and the latest Manager review
with its reason, so Staff can see why they must restart. The warehouse ASN list
also exposes `reinspectionRequired` for a visible status and a start-reinspection
action. Session media presign
requires `expectedRound`; old record IDs and stale upload intents cannot write
into a new round. RETURN replay remains idempotent and never increments twice.

## SKU policy and internal references

`manufactureRequired` is a Seller SKU configuration flag, default false, using the
existing versioned configuration API. Like expiry tracking, it requires lot
tracking. Receiving projects `trackLot`, `manufactureRequired`, `trackExpiry`,
`shelfLifeDays` and the existing inbound threshold without seller declarations.

- Staff does not type LOT codes. When a packaging code is unavailable, the count
  command asks the server to generate an internal receiving reference. Date-controlled
  goods still require quantity rows with their physical dates; the server generates a
  distinct code for each row. Explicit packaging codes remain supported by the API.
- Untracked goods submit `lots: []` with observed units. The server creates the
  stable internal `RCV-<operation UUID>` reference, with `codeSource: RECEIVING`.
  It is not a manufacturer batch. New observed packaging lots use PACKAGING;
  historical lot origins remain UNSPECIFIED rather than being inferred.
- Zero units create no lot.
- Manufacture is required by the explicit SKU flag, or when expiry evaluation has
  no configured duration and therefore needs both physical dates.
- Expiry-controlled goods need expiry, or manufacture plus a configured duration
  from which the server derives expiry. The web shows the computed date and its
  source before saving. Configured duration permits an entered expiry without
  manufacture unless `manufactureRequired` is enabled.

Actual dates, warehouse calendar, existing lot provenance and shelf-life thresholds
remain authoritative on the server. Required manufacture is rechecked during QC
and review. A new receiving-record trigger protects manufacture requirements.
No count, QC or approval automatically makes stock sellable.

## Deployment and verification

Apply migration `20261015140000_receipt_media_and_sku_dates` through the normal
deployment workflow and regenerate Prisma before releasing the API and web
together. Apply `20261016100000_receipt_evidence_soft_delete` for receipt
media deletion, followed by `20261016110000_receipt_reinspection_rounds` for the
restart workflow. The latter also moves existing open receipts whose last review
was RETURN to a new empty round; their earlier data is retained as round one.
Existing strict web clients reject the new receiving policy/source
fields. The earlier `20261015140000_receipt_media_and_sku_dates` migration was
tested against a restored disposable copy after a local database backup before
it was applied locally to fix the reported receiving error. The reinspection
migration was verified on a new disposable PostgreSQL instance and has not been
applied to the project database during this change. Production deployment remains separate.

The web uses camera capture and MediaRecorder when available, with private local
preview before upload and a file-picker fallback. Camera video is silent and
limited to 60 seconds; uploaded videos are governed by the 50 MiB limit. Pending
camera/files/uploads lock receipt navigation until saved or explicitly discarded.
Physical-device camera permission and encoding still require Safari/iPhone and
Chrome/Android acceptance checks; synthetic browser tests do not prove these.

LAN HTTP development uses the device capture/file picker instead of an embedded
camera preview, and a vetted SHA-256 implementation when WebCrypto is unavailable.
The Vite-only `/__private-storage` proxy forwards signed loopback storage URLs to
the fixed `VITE_STORAGE_TARGET` (default `http://localhost:9000`). It preserves the
signed Host, path, query and checksum, and strips app Cookie/Authorization/Origin
headers. This avoids both MinIO CORS mismatches and mobile clients interpreting
`localhost` as the phone. Production continues using direct signed HTTPS storage
URLs; arbitrary LAN HTTP origins are not accepted by the web client.
