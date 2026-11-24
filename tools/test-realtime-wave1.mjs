#!/usr/bin/env node
/**
 * Wave 1 gate (C01) — backend shared contracts, Prisma schema, RLS migration & guardrails.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  BACKEND_ROOT,
  REALTIME_BE_ROOT,
  assertFrozenContracts,
  enforceRealtimeGuardrails,
  writeManifest,
} from './guardrail-realtime-notifications.mjs';

const sharedDir = path.join(REALTIME_BE_ROOT, 'shared');
const portFile = path.join(
  BACKEND_ROOT,
  'packages/shared/src/lib/ports/realtime-event-bus.port.ts',
);
const requiredFiles = [
  portFile,
  path.join(sharedDir, 'entities.ts'),
  path.join(sharedDir, 'in-memory-persistence.ts'),
  path.join(sharedDir, 'test-fixtures.ts'),
  path.join(sharedDir, 'index.ts'),
  path.join(
    BACKEND_ROOT,
    'packages/db/prisma/migrations/20261124090000_realtime_in_app_notifications/migration.sql',
  ),
  path.join(
    BACKEND_ROOT,
    'packages/fanout/test/realtime-notifications/shared-contracts.spec.ts',
  ),
];

const missing = requiredFiles.filter((file) => !existsSync(file));
if (missing.length > 0) {
  console.error(`❌ [C01] Missing Wave 1 artifacts:\n${missing.join('\n')}`);
  process.exit(1);
}

const schemaMatches = execFileSync(
  'grep',
  [
    '-c',
    'in_app_notifications',
    path.join(BACKEND_ROOT, 'packages/db/prisma/schema.prisma'),
  ],
  { encoding: 'utf8' },
).trim();
if (Number(schemaMatches) < 1) {
  console.error('❌ [C01] schema.prisma is missing InAppNotification models.');
  process.exit(1);
}

execFileSync('npm', ['run', 'db:validate'], {
  cwd: BACKEND_ROOT,
  stdio: 'inherit',
});

execFileSync(
  'npx',
  ['tsc', '--noEmit', '-p', 'packages/shared/tsconfig.lib.json'],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

execFileSync(
  'npx',
  ['tsc', '--noEmit', '-p', 'packages/fanout/tsconfig.lib.json'],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

execFileSync(
  'npx',
  [
    'jest',
    '--config',
    'packages/fanout/jest.config.cts',
    '--runInBand',
    '--coverage=false',
    'test/realtime-notifications/shared-contracts.spec.ts',
  ],
  { cwd: BACKEND_ROOT, stdio: 'inherit' },
);

enforceRealtimeGuardrails({
  pkgId: 'C01',
  featureDirs: [portFile, sharedDir],
  indexFile: path.join(sharedDir, 'index.ts'),
  requiredExports: [
    'COLLECTIONS',
    'CollectionMap',
    'ContentPersistence',
    'RAW_SSE_RESPONSE_METADATA',
    'RealtimeDomainError',
    'isNotificationVisibleToPrincipal',
    'sanitizeParamsForRole',
    'InMemoryRealtimePersistence',
    'InMemoryRealtimeBus',
    'makeCanonicalPrincipal',
    'makeCanonicalNotification',
    'makeCanonicalOutboxEvent',
    'seedCanonicalRealtimeScenario',
  ],
  skipSharedManifest: true,
});

writeManifest();
assertFrozenContracts();

console.log(
  '✅ [C01] Backend shared contracts, Prisma migration and realtime guardrails verified.',
);
