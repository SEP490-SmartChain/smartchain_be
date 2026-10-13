# SS-1071 — private receipt photos (FU-21 / UC-39)

Assigned Warehouse Staff attaches packaging or damage photos to an existing
UC-38 counted lot record. Assigned Manager can read verified photos, but cannot
upload or confirm them. This slice provides evidence only: QC classification,
discrepancy reporting, Manager disposition, physical stock posting and notification
remain separate work. SS-1071 and SS-1070 are not complete from this change.

## API and ownership

The base path is
`/v1/warehouses/:warehouseId/asns/:asnId/receiving/records/:recordId/evidence`:

| Method / suffix     | Action                | Actor                    |
| ------------------- | --------------------- | ------------------------ |
| GET                 | `asn_evidence.read`   | Assigned Staff / Manager |
| POST `/presign`     | `asn_evidence.create` | Assigned Staff           |
| POST `/:id/confirm` | `asn_evidence.update` | Original assigned Staff  |
| GET `/:id/download` | `asn_evidence.read`   | Assigned Staff / Manager |

Presign accepts only operation UUID v4, `contentType`, integer `fileSizeBytes`
and lowercase hexadecimal `sha256`. Supported types are JPEG, PNG and WebP;
size is 12 bytes to 5 MiB. The server derives seller, warehouse, receipt, counted
record and uploader. Client-supplied tenant, object key, approval and ownership
fields are rejected. No seller, legacy or mixed-scope principal can use these routes.

There are at most ten durable intents per counted record, including unfinished
uploads. New intents and confirmations require a RECEIVING receipt, ARRIVED or
RECEIVING ASN and a record not yet APPROVED. No initial-count correction is made.
Zero counts have no fabricated lot record to attach photos to.

The public projection contains only photo ID, receiving record ID, MIME, size,
creation and verification timestamps. Staff can see verified photos plus its own
unfinished intents. Manager sees verified photos only. Keys, hashes, uploader IDs
and financial data are excluded. Download only signs a scoped verified photo ID;
it accepts no arbitrary storage key. All paths are UUID-validated.

## Durable upload and confirmation

An immutable database intent commits before storage signing. Its key is derived
as `tenants/<seller>/warehouses/<warehouse>/receipts/<receipt>/records/<record>/evidence/<id>.<extension>`.
The same operation UUID and metadata return the same intent; changed metadata,
record or uploader conflicts. A verified replay returns `upload: null`, so an
unknown confirmation response can be recovered without another upload or photo.
Unverified replay still requires the receipt to remain open and live assignment.

PUT requires the content type and SHA-256 checksum headers returned by presign.
The browser must not send application credentials or bearer tokens to storage,
and must reject redirects and unsafe URL schemes. Confirmation verifies stored length, MIME, exact bytes,
SHA-256 and image signature through the internal storage endpoint. It then
rechecks live actor/assignment and receipt state before setting `verifiedAt`.
Storage I/O is outside SQL transactions. A missing/invalid object remains unverified;
a storage outage returns a retryable error. This does not decode image pixels or
perform malware scanning.

The bucket stays private. Upload signatures expire within 900 seconds; download
signatures within 300 seconds (or earlier per configuration). Previously issued
signed URLs remain usable until expiry; a new download checks current assignment.
Server verification uses `S3_ENDPOINT`; browser signing uses
`S3_PRESIGN_ENDPOINT`. Required CORS headers and storage checks are documented in
[uploads](../packages/uploads/README.md). No new storage credentials are introduced.

Migration `20261012100000_receipt_evidence` adds compound record/warehouse/seller
ownership, RLS, immutable metadata, original-uploader confirmation and count limits.
Writes lock ASN then receipt, matching arrival/count/cancellation. Photo action
grants on ASN/header UPDATE policies permit row locks; dedicated triggers reject
every actual header change under those actions. No stock, ledger, QC approval,
seller notification or worker permission is added.

## Verification

Dedicated restricted-PostgreSQL tests cover ownership, exact retry, confirmation,
concurrent capacity, live revocation, forged metadata, closed receipts and header
mutation denial. Real disposable MinIO tests separately cover upload/read bytes,
private objects, checksum/content-type tampering, image-signature rejection and
missing/mismatched objects. API tests cover strict DTOs, all role/scope boundaries
and authenticated request context. Frontend tests cover strict projections,
private URL/checksum contracts, retry identity and credential-free PUT.

Browser verification uses a disposable API/PostgreSQL/Redis/MinIO environment.
Confirmed photos remain evidence pending QC. Production migration/storage and
P1 billing/P5 notification contracts are not exercised by local evidence.
