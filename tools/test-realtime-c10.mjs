#!/usr/bin/env node
/**
 * Wave 2 gate (C10) — Mobile Realtime Feature (Flutter/Dart).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  MOBILE_ROOT,
  REALTIME_MOBILE_ROOT,
  enforceRealtimeGuardrails,
} from './guardrail-realtime-notifications.mjs';

const featureDir = path.join(REALTIME_MOBILE_ROOT, 'features');
const testDir = path.join(MOBILE_ROOT, 'test/realtime_notifications');
const barrelFile = path.join(featureDir, 'realtime_notifications_feature.dart');
const testFile = path.join(testDir, 'realtime_notifications_test.dart');

const requiredFiles = [
  path.join(featureDir, 'sse_line_parser.dart'),
  path.join(featureDir, 'dio_sse_notification_client.dart'),
  path.join(featureDir, 'mobile_notification_controller.dart'),
  path.join(featureDir, 'notification_bell_button.dart'),
  path.join(featureDir, 'notification_center_sheet.dart'),
  path.join(featureDir, 'urgent_notification_banner.dart'),
  path.join(featureDir, 'notification_presenter.dart'),
  path.join(featureDir, 'realtime_connection_status_source.dart'),
  barrelFile,
  testFile,
];

const missing = requiredFiles.filter((file) => !existsSync(file));
if (missing.length > 0) {
  console.error(`❌ [C10] Missing required files:\n${missing.join('\n')}`);
  process.exit(1);
}

const barrelContent = readFileSync(barrelFile, 'utf8');
const requiredExports = [
  'sse_line_parser.dart',
  'dio_sse_notification_client.dart',
  'mobile_notification_controller.dart',
  'notification_bell_button.dart',
  'notification_center_sheet.dart',
  'urgent_notification_banner.dart',
];
const missingExports = requiredExports.filter(
  (item) => !barrelContent.includes(item),
);
if (missingExports.length > 0) {
  console.error(
    `❌ [C10] Missing barrel exports in realtime_notifications_feature.dart: ${missingExports.join(', ')}`,
  );
  process.exit(1);
}

enforceRealtimeGuardrails({
  pkgId: 'C10',
  featureDirs: [featureDir, testDir],
});

// Strict analyze on C10 feature + test files (zero errors, warnings, or infos).
execFileSync(
  'flutter',
  [
    'analyze',
    'lib/features/realtime_notifications',
    'test/realtime_notifications',
  ],
  { cwd: MOBILE_ROOT, stdio: 'inherit' },
);

// Repo-wide analyze ensuring zero errors/warnings across smartchain_mobile.
execFileSync('flutter', ['analyze', '--no-fatal-infos'], {
  cwd: MOBILE_ROOT,
  stdio: 'inherit',
});

execFileSync(
  'flutter',
  ['test', 'test/realtime_notifications/realtime_notifications_test.dart'],
  { cwd: MOBILE_ROOT, stdio: 'inherit' },
);

console.log(
  '✅ [C10] Mobile realtime notifications feature verified (guardrails + analyze + tests).',
);
