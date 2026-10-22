# SS-1057: shared schematic warehouse layout

This extension provides a Three.js view of existing platform zones and bins. It is
layout planning, not a physical digital twin: cells have no metre conversion, and
configured maximum capacity is not occupancy. Saving never changes bin identity,
zone membership, stock, reservations, QC, putaway tasks or billing.

## API and authorization

`GET /api/v1/warehouses/:warehouseId/visual-layout` returns
`{revision:0, plan:null, savedAt:null}` until saved. Subsequent reads return the
latest immutable revision. Existing `warehouse_layout.read` permits Admin and
assigned Manager; `POST` uses `warehouse_layout.update`, assigned Manager only.
Identity and warehouse context come from authenticated principal and URL. RLS and
the insert guard recheck live role/assignment. Workers receive no new grants.

POST body: `{expectedRevision, plan}`. Plan version 1 contains `width`, `depth`,
`zones:[{zoneId,x,z,width,depth}]`, `bins:[{binId,x,z}]`. Coordinates are integer
schematic cells. Zone coordinates use the floor origin; bin coordinates use the
actual parent zone's origin. Exact allowlists reject authority fields and extra
properties. Limits: 100 zones, 1,000 bins, floor 16–256 cells, zone sides 3–128.
Bins occupy one cell; no zone or same-zone bin overlap is accepted. References
must belong to the target warehouse and bins must have a placed parent zone.
Omitted catalog objects are unplaced; the client shows placed/total bin counts.

A namespaced transaction advisory lock serializes saves. Changed content requires
the current revision. An identical retry of the immediately preceding committed
save returns that revision; unchanged current content adds no revision. Stale
changed content returns `WAREHOUSE.LAYOUT_STALE` (409). Drafts remain in the UI.
The append-only `warehouse_visual_layouts` table keeps author/time/full snapshot;
UPDATE/DELETE are rejected. It does not emit physical zone/bin-change events.

## UI

Warehouse directory → expanded warehouse → Layout → Warehouse 3D. The Three.js
chunk loads on demand. Orbit/zoom/pan and object picking work in view mode.
Arrangement switches to a top view, snaps drags to cells and rejects invalid drops.
Native object selection, numeric placement/zone resizing, cell nudge, undo and
explicit auto-arrange provide keyboard and WebGL-unavailable alternatives.

The scene has zone-type/status colors, real catalog counts and exact configured
capacity strings. No simulated trucks, live occupancy or made-up stock is shown.
All catalog pages are read before editing; a repeated cursor, foreign scope,
duplicate entity or a catalog over the supported limit blocks partial rendering
and saving. Newly created objects absent from an old plan are shown as unplaced;
Manager may place them or explicitly auto-arrange. Scope changes abort reads and
saves and reset the view. Unsaved edits prompt before reload/close/page unload.

## Validation

- Domain and strict nested DTO tests; seven-role HTTP and route-audit tests.
- Restricted disposable PostgreSQL: share/read, no physical mutation, retries,
  no-op saves, concurrency, stale revisions, geometry/foreign reference denial,
  assignment revocation, Admin write denial, immutable history and direct-write guard.
- FE geometry, complete pagination, malformed-response, scope and request tests.
- Local synthetic-transport browser fixture: `node tests/ss1057-visual-browser.mjs`
  in the frontend checkout; no `.env`, real API or shared database is used.

Migration `20261021120000_warehouse_visual_layout` is additive and tested only on
disposable databases. It has not been applied to the project/shared database.
