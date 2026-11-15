// Reuse the established disposable Postgres/Redis lifecycle, never project URLs.
process.env.ALLOCATION_TEST_OPERATIONS = '1';
await import('./run-allocation-tests.mjs');
