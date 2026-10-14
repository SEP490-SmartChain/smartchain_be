# Carrier catalogue admin API (contract for FE)

Base `/api/v1/platform/carriers`, `ORCA_ADMIN` only (others get 403 `AUTH.FORBIDDEN`). Standard envelope (CODE-CONVENTIONS §7.1). Creating catalogue rows **never** creates an adapter or credential: dispatch still needs adapter code for a new carrier.

Optimistic concurrency: every PATCH needs `expectedUpdatedAt` = the `updatedAt` of the last read; mismatch → 409 `*_STALE_UPDATE` (reload and retry). PATCH needs at least one field besides it, else 400 `CATALOG.EMPTY_UPDATE`.

| Method & path | Body | Success | Errors |
| --- | --- | --- | --- |
| `GET /` , `GET /:id` | existing | existing | — |
| `POST /` | `{code, name, isActive?}` code `^[A-Z0-9][A-Z0-9_-]{0,49}$` (trimmed, upper-cased), name 2–100 | 201 `CarrierDetail`; `isActive` defaults to **false** so dispatch cannot pick it before an admin enables it | 400 `VALIDATION.INVALID_REQUEST`, 409 `CATALOG.CARRIER_CODE_DUPLICATE` |
| `PATCH /:id` | `{name?, isActive?, expectedUpdatedAt}` (code immutable) | 200 `CarrierDetail` | 404 `CATALOG.CARRIER_NOT_FOUND`, 409 `CATALOG.CARRIER_STALE_UPDATE` |
| `POST /:id/services` | `{code, name, transportMode, volumetricDivisor 1000–20000, isActive?=true, maxWeightG?, maxLengthCm?, maxWidthCm?, maxHeightCm?, maxDimensionSumCm?}` code `^[A-Z0-9][A-Z0-9_-]{0,39}$` | 201 `CarrierService` | 404 carrier, 409 `CATALOG.SERVICE_CODE_DUPLICATE`, 400 `CATALOG.SERVICE_INVALID_LIMITS` |
| `PATCH /:id/services/:serviceId` | any of `name, transportMode, volumetricDivisor, isActive`, limits (`null` clears a limit), plus `expectedUpdatedAt`; code immutable | 200 `CarrierService` | 404 `CATALOG.SERVICE_NOT_FOUND`, 409 `CATALOG.SERVICE_STALE_UPDATE`, 409 `CATALOG.SERVICE_IN_USE` (divisor change while rate cards reference the service; enabling/disabling is still allowed) |
| `GET /:id/zone-codes` | — | `[{zone, routeCount}]` — **options for the tariff zone selector** | 404 carrier |
| `GET /:id/zones?limit≤100&cursor&fromProvince&toProvince&zone` | — | cursor page (`meta.pagination`) of `{id, carrierId, fromProvince, toProvince, zone, etaDays, createdAt, updatedAt}` | 404 carrier |
| `POST /:id/zones` | `{fromProvince, toProvince, zone, etaDays 1–60}` provinces must be `PROVINCE` codes in admin_divisions; zone `^[A-Z0-9_-]{1,40}$` | 201 zone | 409 `CATALOG.ZONE_ROUTE_DUPLICATE`, 422 `CATALOG.PROVINCE_NOT_FOUND` (`details.codes`) |
| `PATCH /:id/zones/:zoneId` | `{zone?, etaDays?, expectedUpdatedAt}` | 200 zone | 404 `CATALOG.ZONE_NOT_FOUND`, 409 `CATALOG.ZONE_STALE_UPDATE`, 409 `CATALOG.ZONE_IN_USE` |
| `DELETE /:id/zones/:zoneId` | — | 200 `data: null` | 404, 409 `CATALOG.ZONE_IN_USE` |

`ZONE_IN_USE`: the last route defining a zone code cannot be renamed/removed while non-deleted rate cards of that carrier use the code.

Purchase tariff drafts (`POST/PUT /platform/tariffs/purchase`) now reject a zone not configured for the carrier with `RATING.INVALID_ZONE` (400).

Audit: each successful change logs a structured `AuditLog` entry (actor, action `carrier.*`/`carrier_service.*`/`carrier_zone.*`, before/after). It is **not** the durable outbox→Mongo audit used by tariffs: the RLS outbox policy only allows listed action prefixes and `carrier` is not one; durable audit needs a migration.
