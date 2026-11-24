#!/usr/bin/env node
/**
 * Guardrails for the orca-realtime-notifications project (Standard V2).
 *
 * Enforces for every package gate:
 *  1. No `any` escapes (`: any`, `as any`, `any[]`, `<any>`) and no `@ts-ignore`/`@ts-expect-error`.
 *  2. Frozen shared contracts: Wave 1 artifacts (BE/FE/Mobile shared, DB migration,
 *     schema, IAM access, DB context) must not change after Wave 1.
 *  3. Protected composition roots must not change before Wave 4 (`allowRootWiring: true`).
 *  4. Coexistence safety: `mobile-inbound/**` and `google-oauth/**` stay byte-identical.
 *  5. Required exports exist in each package public barrel (`index.ts`).
 *  6. No imports of composition roots (`app.module`, `worker.module`, `fanout.module`)
 *     or sibling Wave 2 feature packages prior to Wave 3.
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
export const MOBILE_ROOT = path.join(WORKSPACE_ROOT, 'smartchain_mobile');

export const MANIFEST_PATH = path.join(
  TOOLS_DIR,
  'realtime-notifications-frozen-manifest.json',
);

export const REALTIME_BE_ROOT = path.join(
  BACKEND_ROOT,
  'packages/fanout/src/lib/realtime-notifications',
);

export const REALTIME_FE_ROOT = path.join(
  FRONTEND_ROOT,
  'src/features/realtime-notifications',
);

export const REALTIME_MOBILE_ROOT = path.join(
  MOBILE_ROOT,
  'lib/features/realtime_notifications',
);

const TS_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs']);
const ALL_EXTENSIONS = new Set([...TS_EXTENSIONS, '.dart']);

const ANY_PATTERNS = [/:\s*any\b/, /\bas\s+any\b/, /\bany\s*\[\]/, /<any>/];

const FORBIDDEN_PATTERNS_ALWAYS = [
  /@ts-ignore/,
  /@ts-expect-error/,
  /from\s+['"][^'"]*fanout\.module['"]/,
  /from\s+['"][^'"]*fanout-worker\.module['"]/,
  /from\s+['"][^'"]*app\.module['"]/,
  /from\s+['"][^'"]*worker\.module['"]/,
];

const SIBLING_FEATURE_NAMES = [
  'notification-center',
  'realtime-stream',
  'ops-event-mapper',
  'commercial-event-mapper',
  'realtime-engine',
  'notification-bell',
  'commercial-live-sync',
];

function listSourceFiles(target, extensions = TS_EXTENSIONS) {
  if (!existsSync(target)) return [];
  const stat = statSync(target);
  if (stat.isFile()) {
    return extensions.has(path.extname(target)) ? [target] : [];
  }
  const files = [];
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    if (
      entry.name === 'node_modules' ||
      entry.name === 'dist' ||
      entry.name === '.dart_tool' ||
      entry.name === '.next'
    ) {
      continue;
    }
    const child = path.join(target, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSourceFiles(child, extensions));
    } else if (extensions.has(path.extname(entry.name))) {
      files.push(child);
    }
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
    for (const file of listSourceFiles(dir, TS_EXTENSIONS)) {
      const lines = readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, index) => {
        const trimmed = line.trimStart();
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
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

export function assertNoForbiddenPatterns(
  featureDirs,
  { allowSiblingFeatureImports = false } = {},
) {
  const violations = [];
  for (const dir of featureDirs) {
    for (const file of listSourceFiles(dir, ALL_EXTENSIONS)) {
      const content = readFileSync(file, 'utf8');
      for (const pattern of FORBIDDEN_PATTERNS_ALWAYS) {
        if (pattern.test(content)) {
          violations.push(`${relativeToWorkspace(file)} matches ${pattern}`);
        }
      }
      if (!allowSiblingFeatureImports) {
        for (const sibling of SIBLING_FEATURE_NAMES) {
          const re = new RegExp(
            `from\\s+['"][^'"]*(?:\\.\\./|features/)${sibling}(?:/|['"])`,
          );
          if (re.test(content)) {
            violations.push(
              `${relativeToWorkspace(file)} illegally imports sibling feature "${sibling}"`,
            );
          }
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
    ...listSourceFiles(path.dirname(indexFile), TS_EXTENSIONS),
  ]);
  const corpus = [...searchable]
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
  const missing = requiredExports.filter(
    (name) =>
      !new RegExp(
        `export\\s+(?:async\\s+|abstract\\s+)?(?:const|class|function|interface|type|enum)\\s+${name}\\b`,
      ).test(corpus) &&
      !new RegExp(`export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`).test(corpus),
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
    if (existsSync(filePath)) {
      bucket[relativeToWorkspace(filePath)] = sha256(filePath);
    }
  };

  add(
    frozen,
    path.join(
      BACKEND_ROOT,
      'packages/shared/src/lib/ports/realtime-event-bus.port.ts',
    ),
  );
  for (const file of listSourceFiles(
    path.join(REALTIME_BE_ROOT, 'shared'),
    TS_EXTENSIONS,
  )) {
    add(frozen, file);
  }
  for (const file of listSourceFiles(
    path.join(REALTIME_FE_ROOT, 'shared'),
    TS_EXTENSIONS,
  )) {
    add(frozen, file);
  }
  add(
    frozen,
    path.join(
      REALTIME_MOBILE_ROOT,
      'shared/realtime_notification_contracts.dart',
    ),
  );
  add(
    frozen,
    path.join(
      BACKEND_ROOT,
      'packages/db/prisma/migrations/20261124090000_realtime_in_app_notifications/migration.sql',
    ),
  );
  add(frozen, path.join(BACKEND_ROOT, 'packages/db/prisma/schema.prisma'));
  add(
    frozen,
    path.join(
      BACKEND_ROOT,
      'packages/db/src/lib/prisma/orca-database-context.ts',
    ),
  );
  add(
    frozen,
    path.join(
      BACKEND_ROOT,
      'packages/iam/src/lib/domain/orca-database-access.ts',
    ),
  );

  const protectedRoots = {};
  const protectedRootPaths = [
    'smartchain_be/packages/fanout/src/index.ts',
    'smartchain_be/packages/fanout/src/lib/fanout.module.ts',
    'smartchain_be/packages/fanout/src/lib/fanout-worker.module.ts',
    'smartchain_be/apps/api/src/app/app.module.ts',
    'smartchain_be/apps/worker/src/app/worker.module.ts',
    'smartchain_be/package.json',
    'smartchain_be/tsconfig.base.json',
    'smartchain_fe/src/components/layout/Topbar.tsx',
    'smartchain_fe/messages/vi.json',
    'smartchain_fe/messages/en.json',
    'smartchain_fe/package.json',
    'smartchain_fe/tsconfig.json',
    'smartchain_mobile/lib/main.dart',
    'smartchain_mobile/lib/app/orca_app_shell.dart',
    'smartchain_mobile/pubspec.yaml',
  ];
  for (const rel of protectedRootPaths) {
    add(protectedRoots, path.join(WORKSPACE_ROOT, rel));
  }

  const coexistenceProtected = {};
  const mobileInboundRoot = path.join(
    BACKEND_ROOT,
    'packages/inventory/src/lib/mobile-inbound',
  );
  for (const file of listSourceFiles(mobileInboundRoot, TS_EXTENSIONS)) {
    add(coexistenceProtected, file);
  }
  const googleBeRoot = path.join(
    BACKEND_ROOT,
    'packages/iam/src/lib/google-oauth',
  );
  for (const file of listSourceFiles(googleBeRoot, TS_EXTENSIONS)) {
    add(coexistenceProtected, file);
  }
  const googleFeRoot = path.join(FRONTEND_ROOT, 'src/features/google-oauth');
  for (const file of listSourceFiles(googleFeRoot, TS_EXTENSIONS)) {
    add(coexistenceProtected, file);
  }

  return {
    generatedAt: '2026-11-24T04:15:00.000Z',
    frozen,
    protectedRoots,
    coexistenceProtected,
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
      'Frozen manifest missing. Run node tools/test-realtime-wave1.mjs first.',
    );
  }
  const violations = [];
  assertUnchanged('frozen-contracts', manifest.frozen, violations);
  assertUnchanged(
    'coexistence-protected',
    manifest.coexistenceProtected,
    violations,
  );
  if (!allowRootWiring) {
    assertUnchanged('protected-root', manifest.protectedRoots, violations);
  } else {
    const allowedForWave4 = new Set([
      'smartchain_be/packages/fanout/src/index.ts',
      'smartchain_be/packages/fanout/src/lib/fanout.module.ts',
      'smartchain_be/packages/fanout/src/lib/fanout-worker.module.ts',
      'smartchain_be/apps/api/src/app/app.module.ts',
      'smartchain_be/apps/worker/src/app/worker.module.ts',
      'smartchain_fe/src/components/layout/Topbar.tsx',
      'smartchain_fe/messages/vi.json',
      'smartchain_fe/messages/en.json',
      'smartchain_mobile/lib/main.dart',
      'smartchain_mobile/lib/app/orca_app_shell.dart',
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
 *   allowSiblingFeatureImports?: boolean;
 *   skipSharedManifest?: boolean;
 * }} options
 */
export function enforceRealtimeGuardrails(options) {
  const {
    pkgId,
    featureDirs,
    indexFile,
    requiredExports = [],
    allowRootWiring = false,
    allowSiblingFeatureImports = false,
    skipSharedManifest = false,
  } = options;

  if (!skipSharedManifest) assertFrozenContracts({ allowRootWiring });
  assertNoAny(featureDirs);
  assertNoForbiddenPatterns(featureDirs, { allowSiblingFeatureImports });
  if (indexFile) assertRequiredExports(indexFile, requiredExports);
  console.log(`✅ [${pkgId}] realtime guardrails passed`);
}
