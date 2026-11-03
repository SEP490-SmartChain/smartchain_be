import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (!process.argv.includes('--compiled')) {
  // Nx's tsc output retains public package aliases. Resolve them in an isolated
  // runtime directory without changing the repository's node_modules or source.
  const runtime = await mkdtemp(join(tmpdir(), 'orca-rules-benchmark-'));
  try {
    const modules = join(runtime, 'node_modules');
    await mkdir(join(modules, '@orca'), { recursive: true });
    await symlink(
      fileURLToPath(new URL('../../../dist/packages/shared', import.meta.url)),
      join(modules, '@orca/shared'),
      'junction',
    );
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(import.meta.url), '--compiled'],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          NODE_PATH: [modules, process.env.NODE_PATH]
            .filter(Boolean)
            .join(delimiter),
        },
      },
    );
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    await rm(runtime, { recursive: true, force: true });
  }
} else {
  const require = createRequire(import.meta.url);
  // Keep this pure evaluator benchmark independent of the Nest composition root.
  const {
    RuleEngine,
  } = require('../../../dist/packages/rules/src/lib/services/rule-engine.service.js');
  const engine = new RuleEngine();
  const samples = 5000;
  const facts = {
    tenantId: 'seller-a',
    provinceCode: '48',
    weightG: 2000,
    itemCount: 1,
    isCod: true,
    codAmountVnd: '9007199254740993',
  };

  function snapshots(kind) {
    return Array.from({ length: 50 }, (_, i) => ({
      id: `rule-${String(i).padStart(2, '0')}`,
      version: 2,
      kind,
      priority: 50 - i,
      isEnabled: true,
      exceptionTenantId: i === 48 ? 'seller-a' : null,
      condition: {
        kind: 'ALL',
        conditions: [
          {
            kind: 'PREDICATE',
            field: 'provinceCode',
            operator: 'EQ',
            value: String(i).padStart(2, '0'),
          },
          { kind: 'PREDICATE', field: 'weightG', operator: 'LTE', value: 2000 },
          { kind: 'PREDICATE', field: 'itemCount', operator: 'GTE', value: 1 },
          {
            kind: 'ANY',
            conditions: [
              {
                kind: 'PREDICATE',
                field: 'codAmountVnd',
                operator: 'GTE',
                value: '9007199254740992',
              },
              {
                kind: 'PREDICATE',
                field: 'isCod',
                operator: 'EQ',
                value: false,
              },
            ],
          },
        ],
      },
      action:
        kind === 'ALLOCATION'
          ? { strategy: 'TOTAL_COST' }
          : {
              carrierServiceId: `service-${i}`,
              fallbackServiceIds: ['standard', 'economy'],
            },
    }));
  }

  console.log(
    `NFR-06: Node ${process.version}, ${process.platform}/${process.arch}, 50 active rules, ${samples} calls per case; validation included.`,
  );
  for (const [name, kind, values, expectedId] of [
    ['allocation matched', 'ALLOCATION', facts, 'rule-48'],
    [
      'allocation unmatched',
      'ALLOCATION',
      { ...facts, provinceCode: '99' },
      undefined,
    ],
    ['carrier matched', 'CARRIER', facts, 'rule-48'],
  ]) {
    const input = { ...values, rules: snapshots(kind) };
    assert.equal(engine.evaluate(kind, input)?.ruleId, expectedId);
    for (let i = 0; i < 200; i++) engine.evaluate(kind, input);
    const timings = [];
    for (let i = 0; i < samples; i++) {
      const start = performance.now();
      const result = engine.evaluate(kind, input);
      timings.push(performance.now() - start);
      assert.equal(result?.ruleId, expectedId);
    }
    timings.sort((a, b) => a - b);
    const mean = timings.reduce((sum, value) => sum + value, 0) / samples;
    const p95 = timings[Math.floor(samples * 0.95)];
    console.log(
      `${name}: mean=${mean.toFixed(3)}ms p95=${p95.toFixed(3)}ms max=${timings.at(-1).toFixed(3)}ms`,
    );
    assert.ok(p95 < 5, `${name}: p95 exceeds the 5ms local benchmark target`);
  }
}
