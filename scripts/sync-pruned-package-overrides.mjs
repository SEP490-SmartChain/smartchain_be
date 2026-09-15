#!/usr/bin/env node

import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const app = process.argv[2];

if (!app || !/^[a-z0-9-]+$/.test(app)) {
  throw new Error('Usage: sync-pruned-package-overrides.mjs <app>');
}

const rootPackagePath = resolve('package.json');
const prunedPackagePath = resolve('dist', 'apps', app, 'package.json');
const [rootPackageJson, prunedPackageJson] = await Promise.all([
  readFile(rootPackagePath, 'utf8'),
  readFile(prunedPackagePath, 'utf8'),
]);
const rootPackage = JSON.parse(rootPackageJson);
const prunedPackage = JSON.parse(prunedPackageJson);

if (rootPackage.overrides) {
  prunedPackage.overrides = rootPackage.overrides;
} else {
  delete prunedPackage.overrides;
}

await writeFile(
  prunedPackagePath,
  `${JSON.stringify(prunedPackage, null, 2)}\n`,
);
