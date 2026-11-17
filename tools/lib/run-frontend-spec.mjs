import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { BACKEND_ROOT } from '../guardrail-google-oauth.mjs';

const CHILD_RUNNER = path.join(BACKEND_ROOT, 'tools/lib/fe-spec-child.mjs');

/**
 * Executes a frontend spec in a dedicated Node process (exit code propagates).
 * @param {string} specPath path relative to smartchain_fe
 */
export function runFrontendSpec(specPath) {
  console.log(`▶ frontend spec: ${specPath}`);
  execFileSync(process.execPath, [CHILD_RUNNER, specPath], {
    cwd: BACKEND_ROOT,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'test' },
  });
}
