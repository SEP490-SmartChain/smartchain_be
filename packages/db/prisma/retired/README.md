# Archived, unmerged prototype migration

`20261008010000_restore_order_intake_scopes.sql` preserves the original prototype
bytes for audit and upgrade regression tests. It is outside `migrations/` and must
not be executed on new deployments: develop's `20261014110000` already restores
the same scopes while retaining the SS-990 permission wrapper.

The `20261014105900_legacy_intake_scope_bridge` migration is a no-op for new and
current-develop databases. Only a database whose Prisma history records the old
prototype, but not the completed develop fix, has the exact known duplicate block
removed before the develop fix runs. Unexpected policy definitions fail closed.
No applied migration record/checksum is rewritten and no business rows are deleted.
Do not reset a development database or edit its migration history automatically;
an archived prototype entry is historical evidence, not a shared released migration.
