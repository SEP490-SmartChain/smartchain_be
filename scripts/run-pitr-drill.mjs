// T10: physical base backup + WAL archive + PITR restore drill on disposable PostgreSQL 16.
// Safety: every container/volume name is scoped by a runId; only loopback ports; the archive and
// data directories live in docker resources created here and are removed in cleanup. No project
// database URL or .env is read.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPitrOutput } from './pitr-output.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const outputRoot = path.resolve(
  process.argv.find((a) => a.startsWith('--out='))?.slice('--out='.length) ??
    path.join(root, 'dist/pitr-drill'),
);
if (process.argv.slice(2).some((a) => !a.startsWith('--out=')))
  throw new Error('Usage: node scripts/run-pitr-drill.mjs [--out=<dir>]');
const { outDir, runId } = createPitrOutput(outputRoot);
const sourceName = `orca-pitr-src-${runId}`;
const restoreName = `orca-pitr-dst-${runId}`;
const archiveVolume = `orca-pitr-archive-${runId}`;
const password = randomBytes(12).toString('hex');

const docker = (args, input) =>
  execFileSync('docker', args, {
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
const cleanup = () => {
  for (const name of [sourceName, restoreName])
    try {
      docker(['rm', '--force', name]);
    } catch {
      /* container already gone */
    }
  try {
    docker(['volume', 'rm', '--force', archiveVolume]);
  } catch {
    /* volume already gone */
  }
};

const startedAt = new Date();
const report = {
  task: 'SS-1322/T10',
  runId,
  mode: 'local-docker-disposable',
  startedAt: startedAt.toISOString(),
  steps: [],
  profile: { image: 'postgres:16-alpine', memory: '768m', cpus: '1' },
};

function step(name, work) {
  const at = new Date();
  const value = work();
  report.steps.push({
    name,
    at: at.toISOString(),
    durationMs: Date.now() - at.getTime(),
    ...(value ?? {}),
  });
  return value;
}

function sql(container, text, database = 'orca_test') {
  return docker(
    [
      'exec',
      '--interactive',
      '-e',
      `PGPASSWORD=${password}`,
      container,
      'psql',
      '-h',
      '127.0.0.1',
      '-X',
      '-q',
      '-t',
      '-A',
      '-U',
      'postgres',
      '-d',
      database,
      '-v',
      'ON_ERROR_STOP=1',
    ],
    text,
  );
}

function businessPhase(phase, container) {
  const port = docker(['port', container, '5432/tcp']).match(
    /^127\.0\.0\.1:(\d+)$/,
  )?.[1];
  if (!port)
    throw new Error(
      'PITR application smoke requires a loopback test database.',
    );
  execFileSync(
    process.execPath,
    [
      'node_modules/nx/dist/bin/nx.js',
      'run',
      'api:test',
      '--testPathPatterns=pitr-recovery.integration',
      '--runInBand',
      '--skipNxCache',
    ],
    {
      cwd: root,
      stdio: 'inherit',
      env: {
        ...process.env,
        NX_DAEMON: 'false',
        NX_ISOLATE_PLUGINS: 'false',
        ORCA_DISPOSABLE_DB: '1',
        ORCA_PROCESS_TYPE: 'api',
        PITR_RECOVERY_PHASE: phase,
        PITR_RECOVERY_DIRECTORY: outDir,
        PITR_TEST_OWNER_URL: `postgresql://postgres:${password}@127.0.0.1:${port}/orca_test`,
        PITR_TEST_APP_URL: `postgresql://orca_app:${password}@127.0.0.1:${port}/orca_test`,
      },
    },
  );
  return JSON.parse(readFileSync(path.join(outDir, `${phase}.json`), 'utf8'));
}

try {
  step('create-archive-volume', () => {
    docker(['volume', 'create', archiveVolume]);
    // Own the destination before postgres starts, otherwise archive_command fails silently.
    docker([
      'run',
      '--rm',
      '--mount',
      `type=volume,src=${archiveVolume},dst=/archive`,
      '--entrypoint',
      'chown',
      'postgres:16-alpine',
      'postgres:postgres',
      '/archive',
    ]);
    return { volume: archiveVolume };
  });
  /** archive_command runs asynchronously: wait until no .ready segment is left behind. */
  const waitForArchive = () => {
    for (let i = 0; i < 120; i += 1) {
      const ready = sql(
        sourceName,
        "SELECT count(*) FROM pg_ls_archive_statusdir() WHERE name LIKE '%.ready'",
      );
      const failed = sql(
        sourceName,
        'SELECT failed_count FROM pg_stat_archiver',
      );
      if (ready === '0' && failed === '0') return { ready: Number(ready) };
      execFileSync('sleep', ['1']);
    }
    throw new Error('WAL archiving did not complete');
  };
  step('start-source-cluster', () => {
    docker([
      'run',
      '--detach',
      '--name',
      sourceName,
      '--memory=768m',
      '--memory-swap=768m',
      '--cpus=1',
      '--publish',
      '127.0.0.1::5432',
      '--mount',
      `type=volume,src=${archiveVolume},dst=/archive`,
      '--env',
      `POSTGRES_PASSWORD=${password}`,
      '--env',
      'POSTGRES_DB=orca_test',
      'postgres:16-alpine',
      '-c',
      'wal_level=replica',
      '-c',
      'archive_mode=on',
      '-c',
      'archive_command=test ! -f /archive/%f && cp %p /archive/%f',
      '-c',
      'archive_timeout=30',
      '-c',
      'max_wal_senders=4',
    ]);
    for (let i = 0; i < 60; i += 1) {
      try {
        if (sql(sourceName, 'SELECT 1') === '1') break;
      } catch {
        /* still starting */
      }
      execFileSync('sleep', ['1']);
    }
    const version = sql(sourceName, 'SHOW server_version');
    const walLevel = sql(sourceName, 'SHOW wal_level');
    const archiveMode = sql(sourceName, 'SHOW archive_mode');
    return { version, walLevel, archiveMode };
  });
  step('apply-migrations', () => {
    // Same principal bootstrap the other disposable runners use, before replaying migrations.
    sql(
      sourceName,
      `CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS;
       CREATE ROLE orca_app LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS;
       CREATE ROLE orca_worker_app NOLOGIN NOSUPERUSER NOBYPASSRLS;`,
    );
    const migrations = execFileSync(
      'ls',
      [path.join(root, 'packages/db/prisma/migrations')],
      { encoding: 'utf8' },
    )
      .split('\n')
      .filter((name) => /^\d/.test(name))
      .sort();
    for (const migration of migrations)
      sql(
        sourceName,
        execFileSync(
          'cat',
          [
            path.join(
              root,
              'packages/db/prisma/migrations',
              migration,
              'migration.sql',
            ),
          ],
          { encoding: 'utf8' },
        ),
      );
    return { migrations: migrations.length };
  });
  step('provision-application-role', () => {
    // Same test bootstrap as the inventory runners. Grants are restored from WAL, not repaired afterwards.
    const port = docker(['port', sourceName, '5432/tcp']).match(
      /^127\.0\.0\.1:(\d+)$/,
    )?.[1];
    if (!port) throw new Error('No loopback source port');
    const ownerUrl = `postgresql://postgres:${password}@127.0.0.1:${port}/orca_test`;
    execFileSync(process.execPath, ['scripts/provision-rls-test-role.mjs'], {
      cwd: root,
      stdio: 'inherit',
      env: {
        ...process.env,
        DATABASE_URL: ownerUrl,
        DIRECT_DATABASE_URL: ownerUrl,
      },
    });
    sql(
      sourceName,
      readFileSync(path.join(root, 'scripts/sql/00-rls-bootstrap.sql'), 'utf8'),
    );
    return { restrictedRole: 'orca_app' };
  });
  step('seed-business-data', () => businessPhase('seed', sourceName));
  step('seed-and-base-backup', () => {
    sql(
      sourceName,
      `CREATE TABLE pitr_marker(id serial PRIMARY KEY, note text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now());
       INSERT INTO pitr_marker(note) VALUES ('before-base-backup');`,
    );
    docker([
      'exec',
      sourceName,
      'sh',
      '-c',
      `PGPASSWORD=${password} pg_basebackup -h 127.0.0.1 -U postgres -D /backup -Ft -z -Xs -P --checkpoint=fast`,
    ]);
    const endOfBackup = sql(sourceName, 'SELECT pg_current_wal_lsn()');
    sql(sourceName, 'SELECT pg_switch_wal()');
    const archive = waitForArchive();
    const latestArchived = sql(
      sourceName,
      "SELECT coalesce(last_archived_wal,'') FROM pg_stat_archiver",
    );
    return { endOfBackup, archive, latestArchived };
  });
  step('business-after-backup', () => {
    const business = businessPhase('after-backup', sourceName);
    const insertedAt = sql(
      sourceName,
      `INSERT INTO pitr_marker(note) VALUES ('after-base-backup-before-target') RETURNING recorded_at`,
    );
    const targetLsn = sql(sourceName, 'SELECT pg_current_wal_lsn()');
    sql(sourceName, 'SELECT pg_switch_wal()');
    execFileSync('sleep', ['1']);
    const laterAt = sql(
      sourceName,
      `INSERT INTO pitr_marker(note) VALUES ('after-recovery-target') RETURNING recorded_at`,
    );
    sql(sourceName, 'SELECT pg_switch_wal()');
    const archive = waitForArchive();
    return { insertedAt, targetLsn, laterAt, archive, business };
  });
  step('copy-artifacts', () => {
    // outDir is a fresh run-owned directory; never remove pre-existing output paths.
    docker(['cp', `${sourceName}:/backup`, path.join(outDir, 'backup')]);
    docker(['cp', `${sourceName}:/archive/.`, path.join(outDir, 'archive')]);
    const files = execFileSync('ls', [path.join(outDir, 'archive')], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean);
    return { archiveFiles: files.filter((f) => !f.endsWith('.backup')).length };
  });
  const simulatedFailure = new Date();
  docker(['stop', sourceName]); // Only this run's fixture becomes unavailable.
  // Commit-aware target: the LSN *after* the target transaction committed. Recovery to this LSN
  // includes that commit and excludes every later one (RR-04).
  const targetStep = report.steps.find(
    (s) => s.name === 'business-after-backup',
  );
  if (!targetStep?.insertedAt || !targetStep.targetLsn)
    throw new Error('Recovery target not recorded.');

  function restoreAndVerify({ suffix, archiveDir, expectSuccess }) {
    const name = `${restoreName}-${suffix}`;
    const result = { suffix, expectSuccess };
    const cleanupOne = () => {
      try {
        docker(['rm', '--force', name]);
      } catch {
        /* already gone */
      }
    };
    try {
      docker([
        'run',
        '--detach',
        '--name',
        name,
        '--memory=768m',
        '--memory-swap=768m',
        '--cpus=1',
        '--publish',
        '127.0.0.1::5432',
        '--env',
        `POSTGRES_PASSWORD=${password}`,
        '--entrypoint',
        'sleep',
        'postgres:16-alpine',
        'infinity',
      ]);
      docker([
        'exec',
        '-u',
        'root',
        name,
        'sh',
        '-c',
        'rm -rf /var/lib/postgresql/data/* /archive/* && mkdir -p /var/lib/postgresql/data /archive',
      ]);
      docker(['cp', path.join(outDir, 'backup'), `${name}:/tmp/backup`]);
      docker(['cp', `${archiveDir}/.`, `${name}:/archive`]);
      docker([
        'exec',
        '-u',
        'root',
        name,
        'sh',
        '-c',
        'tar xzf /tmp/backup/base.tar.gz -C /var/lib/postgresql/data' +
          ' && mkdir -p /var/lib/postgresql/data/pg_wal' +
          ' && tar xzf /tmp/backup/pg_wal.tar.gz -C /var/lib/postgresql/data/pg_wal' +
          ' && chown -R postgres:postgres /var/lib/postgresql/data /archive' +
          ' && chmod 700 /var/lib/postgresql/data',
      ]);
      docker([
        'exec',
        '-u',
        'postgres',
        name,
        'sh',
        '-c',
        `cat > /var/lib/postgresql/data/postgresql.auto.conf <<'EOF'
restore_command = 'cp /archive/%f %p'
recovery_target_lsn = '${targetStep.targetLsn}'
recovery_target_inclusive = on
recovery_target_action = 'promote'
EOF
touch /var/lib/postgresql/data/recovery.signal`,
      ]);
      docker([
        'exec',
        '-d',
        '-u',
        'postgres',
        name,
        'sh',
        '-c',
        'postgres -D /var/lib/postgresql/data -c archive_mode=off -c listen_addresses=* > /tmp/restore.log 2>&1',
      ]);
      let ready = false;
      for (let i = 0; i < 90; i += 1) {
        try {
          if (sql(name, 'SELECT pg_is_in_recovery()') === 'f') {
            ready = true;
            break;
          }
        } catch {
          /* still starting or failed */
        }
        const log = docker(['exec', name, 'cat', '/tmp/restore.log']);
        if (
          /FATAL:.*(?:wrong size|recovery ended|invalid checkpoint|could not locate)/.test(
            log,
          )
        )
          break;
        execFileSync('sleep', ['1']);
      }
      result.ready = ready;
      if (ready) {
        const markers = sql(
          name,
          "SELECT coalesce(string_agg(note, ','), '') FROM (SELECT note FROM pitr_marker ORDER BY id) m",
        );
        result.markers = markers;
        result.positiveOracle = markers.includes(
          'after-base-backup-before-target',
        );
        result.negativeOracle = !markers.includes('after-recovery-target');
        result.businessRows = Number(
          sql(name, 'SELECT count(*) FROM pitr_marker'),
        );
        result.publicTables = Number(
          sql(name, "SELECT count(*) FROM pg_tables WHERE schemaname='public'"),
        );
        result.foreignKeys = Number(
          sql(name, "SELECT count(*) FROM pg_constraint WHERE contype='f'"),
        );
        result.policies = Number(
          sql(
            name,
            "SELECT count(*) FROM pg_policies WHERE schemaname='public'",
          ),
        );
        if (expectSuccess) {
          result.application = businessPhase('restored', name);
          result.businessDatasetMatches =
            result.application.datasetMatches === true;
          result.restrictedRoleUsable =
            result.application.httpReadWrite === true;
          result.usableAt = new Date().toISOString();
        }
        result.latestMarker = sql(
          name,
          `SELECT coalesce(max(recorded_at)::text,'') FROM pitr_marker`,
        );
        result.observedRpoSeconds = Number(
          sql(
            name,
            `SELECT EXTRACT(EPOCH FROM ('${simulatedFailure.toISOString()}'::timestamptz - max(recorded_at)))::int FROM pitr_marker`,
          ),
        );
      }
      result.restoreLog = docker([
        'exec',
        name,
        'tail',
        '-n',
        '20',
        '/tmp/restore.log',
      ]);
    } catch (error) {
      result.error = String(error.stderr ?? error.message).slice(-1500);
    } finally {
      cleanupOne();
    }
    return result;
  }

  step('restore-valid-chain', () =>
    restoreAndVerify({
      suffix: 'ok',
      archiveDir: path.join(outDir, 'archive'),
      expectSuccess: true,
    }),
  );

  // Negative recovery case: a chain with one required WAL segment removed must not claim success.
  step('restore-corrupt-chain', () => {
    const corruptDir = path.join(outDir, 'archive-corrupt');
    execFileSync('cp', ['-R', path.join(outDir, 'archive'), corruptDir]);
    const segments = execFileSync('ls', [corruptDir], { encoding: 'utf8' })
      .split('\n')
      .filter((f) => /^[0-9A-F]{24}$/.test(f))
      .sort();
    const victim = segments[Math.max(1, segments.length - 2)];
    if (!victim)
      throw new Error('No archived segment available for the corrupt case.');
    execFileSync('rm', ['-f', path.join(corruptDir, victim)]);
    const run = restoreAndVerify({
      suffix: 'corrupt',
      archiveDir: corruptDir,
      expectSuccess: false,
    });
    return { ...run, removedSegment: victim };
  });

  // Negative recovery case: byte-corrupted WAL segment must never be accepted silently.
  step('restore-corrupt-bytes', () => {
    const badDir = path.join(outDir, 'archive-badbytes');
    execFileSync('cp', ['-R', path.join(outDir, 'archive'), badDir]);
    const segments = execFileSync('ls', [badDir], { encoding: 'utf8' })
      .split('\n')
      .filter((f) => /^[0-9A-F]{24}$/.test(f))
      .sort();
    const victim = segments[Math.max(1, segments.length - 2)];
    if (!victim)
      throw new Error('No archived segment for the byte-corruption case.');
    appendFileSync(path.join(badDir, victim), 'corrupted-page-bytes');
    const run = restoreAndVerify({
      suffix: 'badbytes',
      archiveDir: badDir,
      expectSuccess: false,
    });
    return { ...run, corruptedSegment: victim };
  });

  const good = report.steps.find((s) => s.name === 'restore-valid-chain');
  const bad = report.steps.find((s) => s.name === 'restore-corrupt-chain');
  const businessOk =
    good?.businessDatasetMatches === true &&
    good?.application?.replayNoDoubleEffect === true &&
    good?.application?.httpReadWrite === true &&
    good?.application?.scopeDenials === true;
  report.usableAt = good?.usableAt;
  report.simulatedFailureAt = simulatedFailure.toISOString();
  report.observedRtoSeconds = good?.usableAt
    ? Math.ceil((Date.parse(good.usableAt) - simulatedFailure.getTime()) / 1000)
    : null;
  const oraclesOk =
    businessOk &&
    good?.ready === true &&
    good?.positiveOracle === true &&
    good?.negativeOracle === true &&
    Number(good?.businessRows) >= 2 &&
    Number(good?.publicTables) > 0 &&
    Number(good?.foreignKeys) > 0 &&
    Number(good?.policies) > 0 &&
    good?.restrictedRoleUsable === true;
  const corruptDetected =
    bad?.ready === false &&
    /FATAL:.*recovery ended before configured recovery target/.test(
      bad?.restoreLog ?? '',
    );
  const badBytes = report.steps.find((s) => s.name === 'restore-corrupt-bytes');
  const corruptBytesDetected =
    badBytes?.ready === false &&
    /FATAL:.*archive file.*wrong size/.test(badBytes?.restoreLog ?? '');
  report.targets = { rpoSeconds: 900, rtoSeconds: 14400 };
  report.oracles = {
    positiveMarkerPresent: good?.positiveOracle === true,
    negativeMarkerAbsent: good?.negativeOracle === true,
    businessRowsAfterRestore: good?.businessRows,
    rlsPoliciesAfterRestore: good?.policies,
    restrictedRoleUsable: good?.restrictedRoleUsable,
    corruptChainRejected: corruptDetected,
    corruptBytesRejected: corruptBytesDetected,
    businessDatasetMatches: businessOk,
    application: good?.application,
  };
  report.assessment = {
    rpo:
      Number(good?.observedRpoSeconds) <= report.targets.rpoSeconds
        ? 'within-target'
        : 'over-target',
    rto:
      report.observedRtoSeconds !== null &&
      report.observedRtoSeconds <= report.targets.rtoSeconds
        ? 'within-target'
        : 'over-target',
    scope: 'same-host local drill; off-host disaster proof remains pending',
  };
  report.status =
    oraclesOk &&
    corruptDetected &&
    corruptBytesDetected &&
    report.assessment.rpo === 'within-target' &&
    report.assessment.rto === 'within-target'
      ? 'PASS'
      : 'FAIL';
  if (report.status !== 'PASS') process.exitCode = 1;
} catch (error) {
  report.status = 'FAIL';
  report.error = String(error.stderr ?? error.message).slice(0, 4000);
  try {
    report.restoreLog = docker([
      'exec',
      restoreName,
      'tail',
      '-n',
      '40',
      '/tmp/restore.log',
    ]).slice(-4000);
  } catch {
    /* no restore log (cluster never started) */
  }
  process.exitCode = 1;
} finally {
  cleanup();
  report.completedAt = new Date().toISOString();
  writeFileSync(
    path.join(outDir, 'PITR-RESULT.json'),
    JSON.stringify(report, null, 2),
  );
  console.log(
    JSON.stringify({
      status: report.status,
      out: path.join(outDir, 'PITR-RESULT.json'),
    }),
  );
}
