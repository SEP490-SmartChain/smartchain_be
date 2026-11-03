import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// No existing URL or .env is read. PostgreSQL lives inside this isolated container.
const repo = fileURLToPath(new URL('..', import.meta.url));
const result = spawnSync(
  'docker',
  [
    'run',
    '--rm',
    '--network',
    'none',
    '--env',
    'ORCA_DISPOSABLE_DB=1',
    '--mount',
    `type=bind,source=${repo},target=/repo,readonly`,
    '--entrypoint',
    'sh',
    'postgres:15-alpine',
    '/repo/packages/db/prisma/tests/run-postgres.sh',
  ],
  { cwd: repo, stdio: 'inherit' },
);
if (result.error) {
  console.error(
    'Cannot start disposable PostgreSQL RLS tests:',
    result.error.message,
  );
}
process.exitCode = result.status ?? 1;
