# SS-1051 — Seller SKU catalog (UC-26–30)

Seller Owner creates, edits, configures and imports own-seller SKUs. Seller Staff and platform roles cannot access the priced catalog projection.

- Create/import physical attributes, optional barcode and exact whole-VND declared cost. Published `.xlsx` input supports optional `barcode` and `declaredCostVnd` headers as text, preserving barcode zeros and currency precision. Existing required headers remain compatible.
- Edits and shelf-life configuration use the last-read `updatedAt` token. Lot/expiry settings preserve existing lot and stock status; future accepted receipts validate manufacturing/expiry dates, shelf-life percentage and recalled/expired lot exclusion.
- Deactivation reviews aggregate outstanding stock and open orders, requires a reason and concurrency token, writes one transactional audit event and preserves existing work. Repeating an already completed deactivation causes no second transition/event.
- New ASN/order lines and submission of a draft ASN reject an inactive SKU. Existing accepted lines may still be handled. The old generic PATCH and ERP status writes cannot bypass the controlled deactivation guard.
- Import validates each row, keeps per-row rejection fields and safely reuses matching existing SKU records on retry. The UI accepts bounded `.xlsx` files only.

API: `GET /v1/catalog/products/:id/deactivation-summary` and `POST /v1/catalog/products/:id/deactivate` supplement create, import, configuration and update endpoints. Server authentication supplies the seller and user context; injected scope fields are rejected.

The SKU operational count function is an explicitly permitted catalog read model. It returns only two aggregates for the authenticated Seller Owner's SKU, executes only as `app_user`, and does not grant catalog callers access to stock or order rows. Its PUBLIC permission is revoked. Migration replay and RLS tests use disposable PostgreSQL, never the project DB.
