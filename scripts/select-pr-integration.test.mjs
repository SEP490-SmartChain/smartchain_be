import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectIntegration } from './select-pr-integration.mjs';

const all = ['catalog', 'inventory', 'rules', 'iam'];
const pr = {
  GITHUB_EVENT_NAME: 'pull_request',
  PLAN_AFFECTED: 'true',
  NX_BASE: '1'.repeat(40),
  NX_HEAD: '2'.repeat(40),
};
const catalog = 'packages/catalog/src/lib/domain/item.ts';

function select({
  files = [['M', catalog]],
  patch = '+export const quantity = 3;',
  affected = ['catalog', 'api'],
  env = {},
  fail,
  head = pr.NX_HEAD,
} = {}) {
  const calls = [];
  const plan = selectIntegration({ ...pr, ...env }, (bin, args) => {
    calls.push([bin, ...args]);
    if (bin === fail) throw new Error('unavailable');
    if (bin.endsWith('/nx')) return JSON.stringify(affected);
    if (args[0] === 'rev-parse') return head;
    if (args[0] === 'merge-base') return pr.NX_BASE;
    if (args.includes('--name-status')) return files.flat().join('\0') + '\0';
    if (args.includes('--unified=0')) return patch;
    assert.fail('unexpected command');
  });
  return { plan, calls };
}

test('schedules the changed domain and downstream integration owners from Nx', () => {
  assert.deepEqual(select().plan.domains, ['catalog']);
  const { plan, calls } = select({
    files: [
      ['A', catalog],
      ['M', 'packages/inventory/src/lib/stock.ts'],
    ],
    affected: ['catalog', 'rules', 'inventory', 'api'],
  });
  assert.deepEqual(plan.domains, ['catalog', 'inventory', 'rules']);
  assert.equal(plan.useAffected, true);
  assert.deepEqual(calls.at(-1).slice(-3), [
    '--base=' + pr.NX_BASE,
    '--head=' + pr.NX_HEAD,
    '--json',
  ]);
});

test('can omit the four domain groups on a docs-only PR', () => {
  assert.deepEqual(
    select({ files: [['M', 'docs/example.md']], affected: [] }).plan.domains,
    [],
  );
});

test('runs application unit changes through Nx and keeps security-sensitive changes on the full schedule', () => {
  const files = [['M', 'apps/api/src/app/orders/order-validation.spec.ts']];
  assert.deepEqual(
    select({ files, affected: ['api', 'api-e2e'] }).plan.domains,
    [],
  );
  assert.deepEqual(
    select({
      files,
      patch: '-expect(hasAccess()).toBe(false);',
      affected: ['api'],
    }).plan.domains,
    all,
  );
});

test('completes full runs and missing SHA fallback without querying Nx', () => {
  for (const env of [
    { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { PLAN_AFFECTED: 'false' },
    { NX_BASE: '' },
    { NX_HEAD: pr.NX_BASE },
  ]) {
    const { plan, calls } = select({ env });
    assert.deepEqual(plan.domains, all);
    assert.equal(plan.useAffected, false);
    assert.equal(calls.length, 0);
  }
});

test('runs all four groups for shared, security-sensitive, config and unknown paths', () => {
  for (const file of [
    'packages/db/prisma/migrations/001/migration.sql',
    'packages/shared/src/lib/currency.ts',
    'packages/iam/src/index.ts',
    'packages/catalog/src/lib/permission.ts',
    'packages/catalog/src/lib/config/test.ts',
    'apps/api/src/main.ts',
    'package-lock.json',
    '.github/workflows/ci.yml',
    'scripts/provision-rls-test-role.mjs',
    'misc/new.ts',
  ]) {
    assert.deepEqual(select({ files: [['M', file]] }).plan.domains, all, file);
  }
  for (const patch of [
    '+  requirePermission(user);',
    '-  if (role === owner) return;',
  ]) {
    assert.deepEqual(select({ patch }).plan.domains, all);
  }
});

test('falls back on deletions, renames, unreliable diff or incomplete Nx result', () => {
  for (const options of [
    {
      files: [
        ['D', catalog],
        ['A', 'packages/orders/src/item.ts'],
      ],
    },
    { files: [] },
    { head: '3'.repeat(40) },
    { affected: [] },
    { affected: ['catalog', 'db'] },
    { affected: null },
    { fail: 'git' },
    { fail: 'node_modules/.bin/nx' },
  ]) {
    assert.deepEqual(select(options).plan.domains, all);
  }
});
