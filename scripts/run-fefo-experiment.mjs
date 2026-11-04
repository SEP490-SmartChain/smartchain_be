// SS-1152: reproducible FEFO vs FIFO write-off experiment.
// Simulation only: no database, no network, no production allocation policy change.
import { execFileSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const outArg = args.find((arg) => arg.startsWith('--out='));
if (args.some((arg) => !arg.startsWith('--out=')) || args.length > 1)
  throw new Error('Usage: node scripts/run-fefo-experiment.mjs [--out=<dir>]');
const outDir = path.resolve(
  root,
  outArg?.slice('--out='.length) ?? 'dist/fefo-experiment',
);
mkdirSync(outDir, { recursive: true });
const startedAt = new Date().toISOString();
execFileSync(
  process.execPath,
  [
    'node_modules/nx/dist/bin/nx.js',
    'run',
    'inventory:test',
    '--runInBand',
    '--skipNxCache',
    '--testPathPatterns=fefo-experiment',
  ],
  {
    cwd: root,
    // Keep stdout for the machine-readable summary; every test line stays on stderr.
    stdio: ['ignore', 2, 2],
    env: {
      ...process.env,
      NX_DAEMON: 'false',
      FEFO_EXPERIMENT_ARTIFACTS: '1',
      FEFO_EXPERIMENT_OUT: outDir,
    },
  },
);
const files = [
  'fefo-experiment-results.json',
  'fefo-experiment-results.csv',
].map((name) => {
  const file = path.join(outDir, name);
  const bytes = readFileSync(file);
  return {
    file,
    bytes: statSync(file).size,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
});
console.log(
  JSON.stringify(
    {
      task: 'SS-1152',
      mode: 'simulation',
      startedAt,
      completedAt: new Date().toISOString(),
      seedMatrix: [7, 11, 23, 42, 1301, 20261103],
      implementation: 'packages/inventory/src/lib/domain/fefo-experiment.ts',
      files,
    },
    null,
    2,
  ),
);
