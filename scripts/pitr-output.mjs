import { lstatSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Each chain gets a fresh directory. Existing chains and unrelated files are never removed. */
export function createPitrOutput(directory) {
  const parent = path.resolve(directory);
  try {
    const entry = lstatSync(parent);
    if (!entry.isDirectory() || entry.isSymbolicLink())
      throw new Error(
        'PITR output must be a directory, not a file or symlink.',
      );
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    mkdirSync(parent, { recursive: true, mode: 0o700 });
  }
  const outDir = mkdtempSync(path.join(parent, 'run-'));
  const runId = path.basename(outDir).slice(4);
  writeFileSync(
    path.join(outDir, 'RUN.json'),
    JSON.stringify({ kind: 'orca-disposable-pitr', runId }, null, 2),
    { flag: 'wx', mode: 0o600 },
  );
  return { outDir, runId };
}
