import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const app = process.argv[2];
assert.ok(['api', 'worker'].includes(app), 'Expected app: api or worker');

const bundle = new URL(`../dist/apps/${app}/main.cjs`, import.meta.url);
const source = await readFile(bundle, 'utf8');
assert.ok(
  /require\(["']@prisma\/client["']\)/.test(source),
  `${app}: Prisma must remain external so its native engine resolves from node_modules`,
);

const requireFromBundle = createRequire(bundle);
const { PrismaClient } = requireFromBundle('@prisma/client');
const client = new PrismaClient({
  // A closed loopback port exercises native engine loading without touching app data.
  datasources: {
    db: {
      url: 'postgresql://runtime_check:runtime_check@127.0.0.1:1/runtime_check?connect_timeout=1',
    },
  },
});

try {
  await assert.rejects(
    client.$connect(),
    (error) => error.errorCode === 'P1001',
    `${app}: expected database-unreachable P1001 after loading the native engine`,
  );
  console.log(
    `${app}: Prisma native engine loaded (${process.platform}/${process.arch})`,
  );
} finally {
  await client.$disconnect();
}
