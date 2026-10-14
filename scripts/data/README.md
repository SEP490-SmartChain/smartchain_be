# Local order address directory

`vietnam-admin-divisions.json` contains the public national administrative directory queried on 09/10/2026 from [Cục Thống kê](https://danhmuchanhchinh.nso.gov.vn/Default.aspx), Cấp Xã, Đến ngày 09/10/2026. All five visible result pages were captured (800 + 800 + 800 + 800 + 121 ward rows). Province codes/names and ward parent codes were derived from those rows: 34 provinces, 3,321 unique wards. This is a dated snapshot, not a live synchronization service.

`divisionsSha256` hashes UTF-8 `JSON.stringify(divisions)` (compact JSON, Unicode preserved). The bootstrap validates that hash, counts, unique codes and province/ward relationships before any write. Refresh the snapshot deliberately from the official directory when administrative changes occur; do not replace names from an undated third-party list. Carrier-specific province/ward IDs require their own mappings.

From the BE root, `node scripts/bootstrap-order-locations.mjs` is read-only. Add `--apply` to insert missing codes or update changed names in a transaction. It rejects non-local databases and production NODE_ENV, never deletes records, and does not create users/orders. Existing code type or parent conflicts require investigation rather than silently moving wards.
