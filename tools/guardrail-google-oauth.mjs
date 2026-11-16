#!/usr/bin/env node
/**
 * Guardrails for the orca-user-google-oauth project.
 *
 * Enforces, for every package gate:
 *  1. No `any` escapes (`: any`, `as any`) in owned feature directories.
 *  2. Frozen shared contracts: Wave 1 artifacts (BE/FE shared, migration,
 *     schema, tooling) must not change after Wave 1 unless explicitly allowed.
 *  3. Protected composition-root files (IamModule, app.module, auth forms,
 *     messages, package/tsconfig) must not change before Wave 4.
 *  4. mobile-inbound coexistence: its feature tree and tooling stay byte-identical.
 *  5. Required exports are present in each package public `index.ts`.
 *  6. No imports of composition roots or sibling feature packages.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLS_DIR = path.dirname(fileURLToPath(import.meta.url));
export const BACKEND_ROOT = path.resolve(TOOLS_DIR, '..');
export const WORKSPACE_ROOT = path.resolve(BACKEND_ROOT, '..');
export const FRONTEND_ROOT = path.join(WORKSPACE_ROOT, 'smartchain_fe');

export const MANIFEST_PATH = path.join(
  TOOLS_DIR,
  'google-oauth-frozen-manifest.json',
);

export const GOOGLE_OAUTH_BACKEND_ROOT = path.join(
  BACKEND_ROOT,
  'packages/iam/src/lib/google-oauth',
);

export const GOOGLE_OAUTH_FRONTEND_ROOT = path.join(
  FRONTEND_ROOT,
  'src/features/google-oauth',
);

const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.mjs',
]);

const ANY_PATTERNS = [/:\s*any\b/, /\bas\s+any\b/, /\bany\s*\[\]/, /<any>/];

const FORBIDDEN_SOURCE_PATTERNS = [
  /@ts-ignore/,
  /@ts-expect-error/,
  /from\s+['"][^'"]*iam\.module['"]/,
  /from\s+['"][^'"]*app\.module['"]/,
  /from\s+['"][^'"]*google-oauth\/features\/(?!\.)/,
];

function listSourceFiles(target) {
  if (!existsSync(target)) return [];
  const stat = statSync(target);
  if (stat.isFile())
    return SOURCE_EXTENSIONS.has(path.extname(target)) ? [target] : [];
  const files = [];
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const child = path.join(target, entry.name);
    if (entry.isDirectory()) files.push(...listSourceFiles(child));
    else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) files.push(child);
  }
  return files;
}

function relativeToWorkspace(filePath) {
  return path.relative(WORKSPACE_ROOT, filePath).split(path.sep).join('/');
}

function sha256(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function fail(messages) {
  const list = Array.isArray(messages) ? messages : [messages];
  console.error(
    `❌ GUARDRAIL FAILED\n${list.map((m) => `   • ${m}`).join('\n')}`,
  );
  process.exit(1);
}

export function assertNoAny(featureDirs) {
  const violations = [];
  for (const dir of featureDirs) {
    for (const file of listSourceFiles(dir)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, index) => {
        if (
          line.trimStart().startsWith('//') ||
          line.trimStart().startsWith('*')
        )
          return;
        if (ANY_PATTERNS.some((pattern) => pattern.test(line))) {
          violations.push(
            `${relativeToWorkspace(file)}:${index + 1}: ${line.trim()}`,
          );
        }
      });
    }
  }
  if (violations.length > 0) {
    fail(['Detected forbidden `any` usage:', ...violations]);
  }
}

export function assertNoForbiddenPatterns(featureDirs) {
  const violations = [];
  for (const dir of featureDirs) {
    for (const file of listSourceFiles(dir)) {
      const content = readFileSync(file, 'utf8');
      for (const pattern of FORBIDDEN_SOURCE_PATTERNS) {
        if (pattern.test(content)) {
          violations.push(`${relativeToWorkspace(file)} matches ${pattern}`);
        }
      }
    }
  }
  if (violations.length > 0) {
    fail(['Detected forbidden source pattern:', ...violations]);
  }
}

export function assertRequiredExports(indexFile, requiredExports) {
  if (!existsSync(indexFile)) {
    fail(`Missing package barrel: ${relativeToWorkspace(indexFile)}`);
  }
  const searchable = new Set([
    indexFile,
    ...listSourceFiles(path.dirname(indexFile)),
  ]);
  const corpus = [...searchable]
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  const missing = requiredExports.filter(
    (name) =>
      !new RegExp(
        `export\\s+(?:async\\s+)?(?:const|class|function|interface|type|enum)\\s+${name}\\b`,
      ).test(corpus),
  );
  if (missing.length > 0) {
    fail([
      `Missing required exports for ${relativeToWorkspace(indexFile)}: ${missing.join(', ')}`,
    ]);
  }
}

export function readManifest() {
  if (!existsSync(MANIFEST_PATH)) return null;
  return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
}

export function computeManifest() {
  const frozen = {};
  const add = (bucket, filePath) => {
    if (existsSync(filePath))
      bucket[relativeToWorkspace(filePath)] = sha256(filePath);
  };

  const beShared = path.join(GOOGLE_OAUTH_BACKEND_ROOT, 'shared');
  for (const file of listSourceFiles(beShared)) add(frozen, file);
  const feShared = path.join(GOOGLE_OAUTH_FRONTEND_ROOT, 'shared');
  for (const file of listSourceFiles(feShared)) add(frozen, file);
  add(
    frozen,
    path.join(
      BACKEND_ROOT,
      'packages/db/prisma/migrations/20261115214500_add_user_google_sub/migration.sql',
    ),
  );

  const protectedRoots = {};
  const protectedFiles = [
    'smartchain_be/packages/db/prisma/schema.prisma',
    'smartchain_be/packages/iam/src/lib/iam.module.ts',
    'smartchain_be/apps/api/src/app/app.module.ts',
    'smartchain_be/package.json',
    'smartchain_be/tsconfig.base.json',
    'smartchain_fe/src/features/auth/components/LoginForm.tsx',
    'smartchain_fe/src/features/auth/components/RegisterBusinessForm.tsx',
    'smartchain_fe/messages/vi.json',
    'smartchain_fe/messages/en.json',
    'smartchain_fe/package.json',
    'smartchain_fe/tsconfig.json',
  ];
  for (const rel of protectedFiles)
    add(protectedRoots, path.join(WORKSPACE_ROOT, rel));

  const mobileInbound = {};
  const mobileInboundRoot = path.join(
    BACKEND_ROOT,
    'packages/inventory/src/lib/mobile-inbound',
  );
  for (const file of listSourceFiles(mobileInboundRoot))
    add(mobileInbound, file);
  const toolsDir = path.join(BACKEND_ROOT, 'tools');
  if (existsSync(toolsDir)) {
    for (const entry of readdirSync(toolsDir)) {
      if (entry.includes('inbound')) {
        add(mobileInbound, path.join(toolsDir, entry));
      }
    }
  }

  return {
    generatedAt: '2026-11-15T14:45:00.000Z',
    frozen,
    protectedRoots,
    mobileInbound,
  };
}

export function writeManifest() {
  const manifest = computeManifest();
  writeFileSync(
    MANIFEST_PATH,
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );
  return manifest;
}

function assertUnchanged(bucketName, entries, violations) {
  for (const [rel, expectedHash] of Object.entries(entries)) {
    const absolute = path.join(WORKSPACE_ROOT, rel);
    if (!existsSync(absolute)) {
      violations.push(`[${bucketName}] missing protected file: ${rel}`);
      continue;
    }
    if (sha256(absolute) !== expectedHash) {
      violations.push(`[${bucketName}] unauthorized change: ${rel}`);
    }
  }
}

export function assertFrozenContracts({ allowRootWiring = false } = {}) {
  const manifest = readManifest();
  if (!manifest) {
    fail(
      'Frozen manifest missing. Run node tools/test-google-oauth-wave1.mjs first.',
    );
  }
  const violations = [];
  assertUnchanged('frozen-contracts', manifest.frozen, violations);
  assertUnchanged('mobile-inbound', manifest.mobileInbound, violations);
  if (!allowRootWiring) {
    assertUnchanged('protected-root', manifest.protectedRoots, violations);
  } else {
    const allowedForWave4 = new Set([
      'smartchain_be/packages/iam/src/lib/iam.module.ts',
      'smartchain_be/apps/api/src/app/app.module.ts',
      'smartchain_fe/src/features/auth/components/LoginForm.tsx',
      'smartchain_fe/src/features/auth/components/RegisterBusinessForm.tsx',
      'smartchain_fe/messages/vi.json',
      'smartchain_fe/messages/en.json',
    ]);
    for (const [rel, expectedHash] of Object.entries(manifest.protectedRoots)) {
      if (allowedForWave4.has(rel)) continue;
      const absolute = path.join(WORKSPACE_ROOT, rel);
      if (!existsSync(absolute)) {
        violations.push(`[protected-root] missing protected file: ${rel}`);
      } else if (sha256(absolute) !== expectedHash) {
        violations.push(`[protected-root] unauthorized change: ${rel}`);
      }
    }
  }
  if (violations.length > 0) fail(violations);
}

/**
 * @param {{
 *   pkgId: string;
 *   featureDirs: string[];
 *   indexFile?: string;
 *   requiredExports?: string[];
 *   allowRootWiring?: boolean;
 *   skipSharedManifest?: boolean;
 * }} options
 */
export function enforceGoogleOAuthGuardrails(options) {
  const {
    pkgId,
    featureDirs,
    indexFile,
    requiredExports = [],
    allowRootWiring = false,
    skipSharedManifest = false,
  } = options;

  if (!skipSharedManifest) assertFrozenContracts({ allowRootWiring });
  assertNoAny(featureDirs);
  assertNoForbiddenPatterns(featureDirs);
  if (indexFile) assertRequiredExports(indexFile, requiredExports);
  console.log(`✅ [${pkgId}] guardrails passed`);
}
