#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtimeDir = path.join(
  root,
  'packages/inventory/src/lib/mobile-inbound/runtime',
);

for (const file of [
  'seller-notification.worker.ts',
  'mobile-inbound.repository.ts',
  'prisma-mobile-inbound.repository.ts',
  'system-mobile-clock.ts',
]) {
  const absolute = path.join(runtimeDir, file);
  if (!fs.existsSync(absolute)) {
    console.error(`❌ [C11] Missing runtime adapter ${file}`);
    process.exit(1);
  }
  const source = fs.readFileSync(absolute, 'utf8');
  if (/(:\s*any\b|\bas\s+any\b|Record<string,\s*any>)/.test(source)) {
    console.error(`❌ [C11] Forbidden any escape hatch in ${file}`);
    process.exit(1);
  }
}

if (
  !fs.existsSync(
    path.join(
      root,
      'packages/db/prisma/migrations/20261115120000_mobile_inbound_request_operation_key/migration.sql',
    ),
  )
) {
  console.error('❌ [C11] Missing request_operation_key migration');
  process.exit(1);
}

execSync('npm run db:validate', { cwd: root, stdio: 'inherit' });
execSync(
  'npx jest --config packages/inventory/jest.config.cts --runInBand --coverage=false test/mobile-inbound/seller-notification.worker.test.ts test/mobile-inbound/prisma-mobile-inbound.repository.test.ts test/mobile-inbound/prisma-mobile-inbound.di.test.ts test/mobile-inbound/mobile-inbound.module.test.ts',
  { cwd: root, stdio: 'inherit' },
);

console.log(
  '✅ [C11] Repository port, Prisma mapping, DI, migration contract and seller worker verified.',
);
