#!/usr/bin/env node
/**
 * Child process that loads a TypeScript/TSX frontend spec through Vite's SSR
 * module loader so `node:test` can execute it without a bundler step.
 *
 * Usage: node tools/lib/fe-spec-child.mjs tests/google-oauth/<spec>.spec.tsx
 */
import { after } from 'node:test';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const specArg = process.argv[2];
if (!specArg) {
  console.error(
    'fe-spec-child.mjs requires a spec path relative to smartchain_fe',
  );
  process.exit(2);
}

const FRONTEND_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../smartchain_fe',
);

const requireFromFrontend = createRequire(
  path.join(FRONTEND_ROOT, 'package.json'),
);
const viteEntry = requireFromFrontend.resolve('vite');
const { createServer } = await import(pathToFileURL(viteEntry).href);

const server = await createServer({
  configFile: false,
  envFile: false,
  root: FRONTEND_ROOT,
  logLevel: 'warn',
  resolve: {
    alias: {
      '@': path.join(FRONTEND_ROOT, 'src'),
    },
  },
  esbuild: { jsx: 'automatic' },
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, watch: null, ws: false },
});

after(async () => {
  await server.close();
});

await server.ssrLoadModule(path.resolve(FRONTEND_ROOT, specArg));
