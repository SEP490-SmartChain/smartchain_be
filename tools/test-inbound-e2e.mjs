#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(root, '..');
const mobileRoot = path.join(repoRoot, 'smartchain_mobile');
const featureRoot = path.join(
  root,
  'packages/inventory/src/lib/mobile-inbound/features',
);
const runtimeRoot = path.join(
  root,
  'packages/inventory/src/lib/mobile-inbound/runtime',
);

const failures = [];
function check(condition, message) {
  if (!condition) failures.push(message);
}
function read(file) {
  return fs.readFileSync(file, 'utf8');
}
function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

// 1. Frozen Wave 1 contracts must be byte-identical.
const frozen = {
  'smartchain_be/packages/inventory/src/lib/mobile-inbound/shared/entities.ts':
    '724960cf6d3fbe7dce67bc1c646de1f5e78f8127963c9e77fbaac0fcf1dc9517',
  'smartchain_be/packages/inventory/src/lib/mobile-inbound/shared/in-memory-persistence.ts':
    'acdfeb83941e95ef7a04eaf2f10df1ab28bf0c32c8bf4fd266be97f861e31317',
  'smartchain_be/packages/inventory/src/lib/mobile-inbound/shared/index.ts':
    '68ee356d198bf8b5f922ba71642601f1439474df2f68f6069e014617d7ec5ee3',
  'smartchain_be/packages/inventory/src/lib/mobile-inbound/shared/test-fixtures.ts':
    'a090ac04a0f45a5d51698f4d512a3149a073c7a0cdacb3b32196c2cfd08d280d',
  'smartchain_mobile/lib/shared/contracts.dart':
    'e33433db603e30600a3c6da6681e8b6e69a70f9b12192216320c0836e132c2a0',
  'smartchain_mobile/lib/shared/index.dart':
    'aecdc2866907d4debd57b9e18ac768b24d2a612c92dd8aeb885489f1fecdbc6e',
  'smartchain_mobile/lib/shared/test_fixtures.dart':
    'b3aabbd2e4ab2428c4c25d29a41b723fdfd290a78348e450b133d46d6fc68bb5',
};
for (const [relative, expected] of Object.entries(frozen)) {
  const absolute = path.join(repoRoot, relative);
  check(fs.existsSync(absolute), `Missing frozen contract ${relative}`);
  if (fs.existsSync(absolute)) {
    check(
      sha256(absolute) === expected,
      `Frozen contract modified: ${relative}`,
    );
  }
}

// 2. Required package wiring and route precedence.
const packages = [
  {
    id: 'C03',
    dir: 'asn-lookup',
    index: [
      'AsnLookupController',
      'AsnLookupService',
      'C03_CONTROLLERS',
      'C03_PROVIDERS',
    ],
    controller: 'asn-lookup/asn-lookup.controller.ts',
    staticRoute: '/lookup',
    dynamicRoute: '/asns/:asnId/start-inspection',
  },
  {
    id: 'C04',
    dir: 'video-evidence',
    index: [
      'VideoEvidenceController',
      'VideoEvidenceService',
      'C04_CONTROLLERS',
      'C04_PROVIDERS',
    ],
    controller: 'video-evidence/video-evidence.controller.ts',
    staticRoute: '/asns/:asnId/evidence/presign',
    dynamicRoute: '/asns/:asnId/evidence/:evidenceId/confirm',
  },
  {
    id: 'C05',
    dir: 'count-discrepancy',
    index: [
      'CountDiscrepancyController',
      'CountDiscrepancyService',
      'C05_CONTROLLERS',
      'C05_PROVIDERS',
    ],
    controller: 'count-discrepancy/count-discrepancy.controller.ts',
    staticRoute: null,
    dynamicRoute: null,
  },
  {
    id: 'C06',
    dir: 'qr-putaway',
    index: [
      'QrPutawayController',
      'QrPutawayService',
      'C06_CONTROLLERS',
      'C06_PROVIDERS',
    ],
    controller: 'qr-putaway/qr-putaway.controller.ts',
    staticRoute: '/bins/lookup',
    dynamicRoute: '/asns/:asnId/confirm-putaway',
  },
];

for (const pkg of packages) {
  const dir = path.join(featureRoot, pkg.dir);
  check(fs.existsSync(dir), `Missing feature directory ${pkg.dir}`);
  const entry = path.join(dir, 'index.ts');
  check(fs.existsSync(entry), `Missing ${pkg.id} index.ts`);
  if (!fs.existsSync(entry)) continue;
  const content = read(entry);
  for (const symbol of pkg.index) {
    check(
      content.includes(symbol),
      `${pkg.id} index.ts does not export ${symbol}`,
    );
  }
  if (pkg.staticRoute) {
    const controller = read(path.join(dir, path.basename(pkg.controller)));
    const staticIndex = controller.indexOf(pkg.staticRoute);
    const dynamicIndex = controller.indexOf(pkg.dynamicRoute);
    check(
      staticIndex >= 0,
      `${pkg.id} is missing static route ${pkg.staticRoute}`,
    );
    check(
      dynamicIndex >= 0,
      `${pkg.id} is missing dynamic route ${pkg.dynamicRoute}`,
    );
    check(
      staticIndex >= 0 && dynamicIndex >= 0 && staticIndex < dynamicIndex,
      `${pkg.id} declares a dynamic route before its static sibling`,
    );
  }
}

// 3. API boundary controller and Flutter wizard integration.
const apiControllerPath = path.join(
  root,
  'apps/api/src/app/inventory/mobile-inbound.controller.ts',
);
check(fs.existsSync(apiControllerPath), 'Missing C12 API boundary controller');
if (fs.existsSync(apiControllerPath)) {
  const apiController = read(apiControllerPath);
  check(
    apiController.includes("@RequireRoles('WAREHOUSE_STAFF')"),
    'API controller must require WAREHOUSE_STAFF',
  );
  const presignIndex = apiController.indexOf(
    "Post('asns/:asnId/evidence/presign')",
  );
  const confirmIndex = apiController.indexOf(
    "Post('asns/:asnId/evidence/:evidenceId/confirm')",
  );
  check(
    presignIndex >= 0 && confirmIndex >= 0 && presignIndex < confirmIndex,
    'API controller declares evidence confirm before presign',
  );
  check(
    apiController.includes('MobileInboundServiceAdapter'),
    'API controller is not wired to the production service adapter',
  );
  const binsIndex = apiController.indexOf("Get('bins/lookup')");
  const startIndex = apiController.indexOf(
    "Post('asns/:asnId/start-inspection')",
  );
  check(
    binsIndex >= 0 && startIndex >= 0 && binsIndex < startIndex,
    'API controller declares the bins lookup after a dynamic ASN route',
  );
}

const appModule = read(path.join(root, 'apps/api/src/app/app.module.ts'));
for (const symbol of [
  'MobileInboundController',
  'MobileInboundServiceAdapter',
]) {
  check(appModule.includes(symbol), `AppModule does not register ${symbol}`);
}

const moduleFile = path.join(
  root,
  'packages/inventory/src/lib/mobile-inbound/mobile-inbound.module.ts',
);
check(fs.existsSync(moduleFile), 'Missing MobileInboundModule');
if (fs.existsSync(moduleFile)) {
  check(
    read(moduleFile).includes('static forRoot('),
    'MobileInboundModule has no runtime composition entry point',
  );
}

const repositoryFile = path.join(
  root,
  'packages/inventory/src/lib/mobile-inbound/runtime/prisma-mobile-inbound.repository.ts',
);
check(fs.existsSync(repositoryFile), 'Missing PrismaMobileInboundRepository');
if (fs.existsSync(repositoryFile)) {
  const repository = read(repositoryFile);
  check(
    repository.includes('requestOperationKey'),
    'Prisma repository does not persist the request operation key',
  );
  check(
    repository.includes('withOrcaContext'),
    'Prisma repository does not open an ORCA RLS transaction',
  );
}
const schema = read(path.join(root, 'packages/db/prisma/schema.prisma'));
check(
  schema.includes('request_operation_key'),
  'Prisma schema is missing request_operation_key migration contract',
);
const migrationDir = path.join(
  root,
  'packages/db/prisma/migrations/20261115120000_mobile_inbound_request_operation_key',
);
check(
  fs.existsSync(path.join(migrationDir, 'migration.sql')),
  'Missing mobile-inbound request_operation_key migration',
);

const packageIndex = read(path.join(root, 'packages/inventory/src/index.ts'));
for (const modulePath of [
  './lib/mobile-inbound/mobile-inbound.module',
  './lib/mobile-inbound/features/asn-lookup',
  './lib/mobile-inbound/features/video-evidence',
  './lib/mobile-inbound/features/count-discrepancy',
  './lib/mobile-inbound/features/qr-putaway',
  './lib/mobile-inbound/runtime/seller-notification.worker',
  './lib/mobile-inbound/runtime/mobile-inbound.repository',
  './lib/mobile-inbound/runtime/prisma-mobile-inbound.repository',
]) {
  check(
    packageIndex.includes(modulePath),
    `Package index does not export ${modulePath}`,
  );
}
const mobileMainPath = path.join(mobileRoot, 'lib/main.dart');
check(fs.existsSync(mobileMainPath), 'Missing C12 Flutter wizard main.dart');
if (fs.existsSync(mobileMainPath)) {
  const main = read(mobileMainPath);
  for (const symbol of [
    'AsnScannerScreen',
    'VideoRecorderCard',
    'InspectionCountScreen',
    'BinPutawayScreen',
    'DioMobileInboundApiClient',
  ]) {
    check(main.includes(symbol), `Flutter wizard does not wire ${symbol}`);
  }
  check(
    main.indexOf('_step = 0') < main.indexOf('VideoRecorderCard') &&
      main.indexOf('VideoRecorderCard') <
        main.indexOf('InspectionCountScreen') &&
      main.indexOf('InspectionCountScreen') < main.indexOf('BinPutawayScreen'),
    'Flutter wizard does not preserve the C07 → C08 → C09 → C10 order',
  );
}

// 4. Compiler-lock escape hatches and frozen mobile feature contracts.
for (const dir of [featureRoot, runtimeRoot]) {
  for (const file of walk(dir).filter((item) => item.endsWith('.ts'))) {
    const source = read(file);
    check(
      !/(:\s*any\b|\bas\s+any\b|Record<string,\s*any>)/.test(source),
      `Forbidden 'any' escape hatch in ${path.relative(root, file)}`,
    );
  }
}
const mobileFeatures = path.join(mobileRoot, 'lib/features');
const mobilePackages = {
  C07: [
    'asn_scanner',
    ['C07_FEATURE_NAME', 'AsnScannerScreen', 'AsnScannerController'],
  ],
  C08: [
    'video_recorder',
    ['C08_FEATURE_NAME', 'VideoRecorderCard', 'VideoEvidenceController'],
  ],
  C09: [
    'inspection_count',
    ['C09_FEATURE_NAME', 'InspectionCountScreen', 'InspectionCountController'],
  ],
  C10: [
    'bin_putaway',
    ['C10_FEATURE_NAME', 'BinPutawayScreen', 'BinPutawayController'],
  ],
};
for (const [id, [dirName, symbols]] of Object.entries(mobilePackages)) {
  const dir = path.join(mobileFeatures, dirName);
  const entry = path.join(dir, 'index.dart');
  check(fs.existsSync(entry), `${id} index.dart is missing`);
  if (fs.existsSync(entry)) {
    const content = read(entry);
    for (const symbol of symbols) {
      check(
        content.includes(symbol),
        `${id} index.dart does not export ${symbol}`,
      );
    }
  }
  for (const file of walk(dir).filter((item) => item.endsWith('.dart'))) {
    check(
      !/\bdynamic\b/.test(read(file)),
      `Forbidden 'dynamic' in ${path.relative(root, file)}`,
    );
  }
}

// 5. Cross-package semantic audit: canonical field names must survive the slice.
const semanticFiles = [
  ...walk(featureRoot).filter((item) => item.endsWith('.ts')),
  ...walk(runtimeRoot).filter((item) => item.endsWith('.ts')),
];
const semanticSource = semanticFiles.map((file) => read(file)).join('\n');
for (const field of [
  'declaredQty',
  'receivedQty',
  'varianceQty',
  'videoEvidenceId',
  'stockState',
  'AWAITING_SELLER_CONFIRMATION',
  'inbound.discrepancy.seller_notified',
]) {
  check(
    semanticSource.includes(field),
    `Cross-package audit lost canonical field ${field}`,
  );
}

if (failures.length > 0) {
  console.error('❌ [E2E] Cross-package audit failed:');
  for (const failure of failures) console.error(`   - ${failure}`);
  process.exit(1);
}

console.log(
  '✅ [E2E] Frozen contracts, package exports, route precedence and field invariants verified.',
);
console.log(
  '▶ [E2E] Running the two receiving flows through C03 → C04 → C05 → C06...',
);

execSync(
  'npx jest --config packages/inventory/jest.config.cts --runInBand --coverage=false test/mobile-inbound/e2e.test.ts',
  { cwd: root, stdio: 'inherit' },
);

console.log(
  '✅ [E2E] Matched and discrepancy receiving flows passed end to end.',
);
