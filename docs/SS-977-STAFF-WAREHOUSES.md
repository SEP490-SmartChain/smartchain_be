# SS-977 — ORCA staff warehouse scope

Based on existing `src` authentication, IAM repositories, Prisma transaction context,
HTTP envelopes and outbox audit consumer. Branch starts from `develop` (`138d33f`).

## Task coverage

| Task   | Implementation                                                                                                                            |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| SS-979 | Reuses the seven roles and TENANT/PLATFORM identity already present on develop.                                                           |
| SS-980 | Reuses `PlatformUserWarehouse`; adds replacement API, active assignment projection, per-request reload and restricted RLS policies.       |
| SS-981 | Reuses `scripts/sql/14-orca-role-accounts.sql`; verified twice on a disposable database, including seven role grants and password hashes. |
| SS-982 | Frontend `/admin/staff` is on the separate FE SS-977 branch.                                                                              |
| SS-983 | Controller/DTO Swagger annotations and API contract below.                                                                                |
| SS-984 | DTO/service/HTTP tests, current-session revocation, Prisma integration and PostgreSQL RLS tests.                                          |

## API contract

All endpoints require the existing bearer session and current PLATFORM `ORCA_ADMIN`.
Actor scope and identity come from authentication. No client-supplied tenant or actor scope is accepted.

| Method | Path                                | Result                                                                |
| ------ | ----------------------------------- | --------------------------------------------------------------------- |
| GET    | `/v1/admin/staff`                   | Active platform staff: `userId`, `fullName`, `email`, `warehouseIds`. |
| GET    | `/v1/admin/staff/warehouse-options` | Active platform warehouses: `id`, `code`, `name`.                     |
| PUT    | `/v1/admin/staff/:id/warehouses`    | Staff record with the confirmed replacement assignments.              |

GET uses the existing cursor pagination DTO (`limit`, `cursor`) and optional `search`
(maximum 100 characters). Cursor and staff ID are UUID v4. Lists are ordered by ID;
`data` is an array and `meta.pagination` contains `limit`, `hasNext`, `nextCursor`.

PUT body:

```json
{
  "warehouseIds": ["00000000-0000-4000-8000-000000000001"]
}
```

At most 100 distinct UUID v4 values, all referring to active platform warehouses.
UUID identity is case-insensitive: uppercase input is accepted, mixed-case duplicates
are rejected, and assignment responses and audit payloads use lowercase warehouse IDs.
`{"warehouseIds": []}` revokes all warehouse assignments. This replaces the whole set;
it does not change roles. Repeating the same set has no additional effect.

Success uses the standard envelope:

```json
{
  "success": true,
  "data": {
    "userId": "00000000-0000-4000-8000-000000000002",
    "fullName": "Example staff",
    "email": "staff@example.test",
    "warehouseIds": []
  },
  "meta": {
    "timestamp": "2026-10-06T00:00:00.000Z",
    "path": "/v1/admin/staff/00000000-0000-4000-8000-000000000002/warehouses",
    "requestId": "example"
  }
}
```

| Status | Error code                         | Cause                                                                                  |
| ------ | ---------------------------------- | -------------------------------------------------------------------------------------- |
| 400    | `VALIDATION.INVALID_REQUEST`       | Invalid UUID, missing/duplicate/oversized array, unknown input field or invalid query. |
| 400    | `IAM.INVALID_WAREHOUSE_ASSIGNMENT` | A selected warehouse is missing, inactive, deleted or outside platform ownership.      |
| 401    | `AUTH.UNAUTHENTICATED`             | Missing or invalid session.                                                            |
| 403    | `AUTH.FORBIDDEN`                   | Actor lacks the required admin role/action in platform scope.                          |
| 404    | `IAM.PLATFORM_STAFF_NOT_FOUND`     | Target platform staff is missing, inactive or deleted.                                 |

## Persistence and audit

Replacement locks the target staff row and runs in one transaction. Removed assignments
retain their history with `revokedAt`; new grants record `assignedBy` and `assignedAt`.
The same transaction writes `platform_user.warehouses_assigned` to the existing outbox.
The existing user outbox consumer records `IAM_STAFF_WAREHOUSES_ASSIGNED` in Mongo audit,
with `owner_scope=PLATFORM`, `tenant_id=null` and deduplication by outbox event ID.

Migration `20261006100000_platform_staff_warehouse_assignment` replaces the former broad
assignment policy with current admin/action checks. Runtime access uses application RLS,
not owner credentials. Existing own-assignment read remains available for authentication.

The existing auth repository reloads live role grants and assignments for each request;
warehouse assignments are not copied into stale JWT claims. Warehouse scope continues to
be combined with the existing action policy. Assignment alone grants no extra actions.

## Verification and rollout

Disposable PostgreSQL tests replay migrations, test RLS, retain revoked history, reject
self-assignment, and verify current-session revocation. The Prisma integration suite
requires `ORCA_DISPOSABLE_DB=1` and dedicated `AUTH_TEST_OWNER_URL` / `AUTH_TEST_APP_URL`
ending in `_test`; fixture setup uses the owner and runtime operations use `app_user`.
Seed the existing demo script twice before the seven-account integration test.

The migration and demo seed were tested only on disposable databases. They have not been
applied to a shared/project database. Production deployment and Figma design are outside
this coding change.
