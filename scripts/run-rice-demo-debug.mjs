// SS-1099: create our own disposable database; never accept project DB URLs/.env.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const rehearse = args.includes('--rehearse');
const siteArgs = args.filter((arg) => arg.startsWith('--site='));
const site = siteArgs[0]?.slice('--site='.length) ?? 'HN';
if (
  (keep && rehearse) ||
  siteArgs.length > 1 ||
  !['HN', 'DN'].includes(site) ||
  args.some((arg) => !['--keep', '--rehearse', `--site=${site}`].includes(arg))
)
  throw new Error(
    'Usage: node scripts/run-rice-demo.mjs [--keep | --rehearse] [--site=HN|DN]',
  );
const database = 'orca_ss1099_test';
const password = randomBytes(24).toString('hex');
const docker = (args, input) => {
  try {
    return execFileSync('docker', args, {
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    }).trim();
  } catch (error) {
    if (error.stderr) console.error(String(error.stderr));
    throw error;
  }
};
let container;
let retained = false;
const stop = () => {
  if (container && !retained) {
    docker(['rm', '--force', container]);
    container = undefined;
  }
};
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    stop();
    process.exit(1);
  });
try {
  container = docker([
    'run',
    '--detach',
    '--label',
    'orca.ss1099.disposable=1',
    '--memory=768m',
    '--memory-swap=768m',
    '--cpus=1',
    '--publish',
    '127.0.0.1::5432',
    '--env',
    `POSTGRES_DB=${database}`,
    '--env',
    `POSTGRES_PASSWORD=${password}`,
    'postgres:16-alpine',
  ]);
  let ready = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      docker([
        'exec',
        container,
        'pg_isready',
        '-h',
        '127.0.0.1',
        '-U',
        'postgres',
        '-d',
        database,
      ]);
      ready = true;
      break;
    } catch {
      await delay(1000);
    }
  }
  if (!ready) throw new Error('Disposable rice-demo PostgreSQL did not start.');
  const sql = (input) =>
    docker(
      [
        'exec',
        '--interactive',
        container,
        'psql',
        '-h',
        '127.0.0.1',
        '-X',
        '-q',
        '-A',
        '-t',
        '-U',
        'postgres',
        '-d',
        database,
        '-v',
        'ON_ERROR_STOP=1',
      ],
      input,
    );
  sql('CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS;');
  const migrations = path.join(root, 'packages/db/prisma/migrations');
  for (const migration of readdirSync(migrations)
    .sort()
    .filter((name) => /^\d{14}_/.test(name))) {
    try {
      sql(
        readFileSync(path.join(migrations, migration, 'migration.sql'), 'utf8'),
      );
    } catch {
      throw new Error(`SS1099.MIGRATION_FAILED: ${migration}`);
    }
  }
  sql(
    readFileSync(path.join(root, 'scripts/sql/00-rls-bootstrap.sql'), 'utf8'),
  );
  sql(`ALTER ROLE app_user LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS;
    ALTER ROLE orca_worker_app LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS;`);
  const seedSource = readFileSync(
    path.join(root, 'scripts/sql/16-screen1-rice-demo.sql'),
    'utf8',
  );
  // site is allowlisted before Docker starts; it is not an arbitrary SQL input.
  const siteSetting = `SET orca.ss1099_site='${site}';\n`;
  const seed = siteSetting + seedSource;
  let refused = false;
  try {
    sql(seed);
  } catch {
    refused = true;
  }
  if (
    !refused ||
    sql("SELECT count(*) FROM tenants WHERE slug='ss1099-rice-demo'") !== '0'
  )
    throw new Error('SS1099.UNMARKED_DATABASE_WAS_NOT_REJECTED');
  console.log('PASS: unmarked target refused before seed writes.');
  docker([
    'exec',
    container,
    'psql',
    '-h',
    '127.0.0.1',
    '-X',
    '-q',
    '-U',
    'postgres',
    '-d',
    'postgres',
    '-c',
    "COMMENT ON DATABASE postgres IS 'orca:ss1099:disposable'",
  ]);
  let wrongDatabaseRefused = false;
  try {
    docker(
      [
        'exec',
        '--interactive',
        container,
        'psql',
        '-h',
        '127.0.0.1',
        '-X',
        '-q',
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-v',
        'ON_ERROR_STOP=1',
      ],
      seed,
    );
  } catch {
    wrongDatabaseRefused = true;
  }
  if (!wrongDatabaseRefused)
    throw new Error('SS1099.WRONG_DATABASE_WAS_NOT_REJECTED');
  console.log('PASS: wrong database refused even with the fixture marker.');
  sql(`COMMENT ON DATABASE ${database} IS 'orca:ss1099:disposable';`);
  sql(seed);
  sql(seed);
  let siteConflictRefused = false;
  try {
    sql(
      `SET orca.ss1099_site='${site === 'HN' ? 'DN' : 'HN'}';\n${seedSource}`,
    );
  } catch {
    siteConflictRefused = true;
  }
  if (!siteConflictRefused)
    throw new Error('SS1099.SITE_CONFLICT_NOT_REJECTED');
  console.log('PASS: reseeding cannot move the fixture to another site.');
  sql(
    siteSetting +
      readFileSync(
        path.join(root, 'packages/db/prisma/tests/ss1099-rice.sql'),
        'utf8',
      ),
  );
  console.log(
    'PASS: 200-bag fixture seeded and repeated with constraints enabled.',
  );
  const port = docker(['port', container, '5432/tcp']).match(
    /^127\.0\.0\.1:(\d+)$/,
  )?.[1];
  if (!port) throw new Error('SS1099.LOOPBACK_REQUIRED');
  const url = (role) =>
    `postgresql://${role}:${password}@127.0.0.1:${port}/${database}`;
  if (keep) {
    const output = path.join(
      root,
      '.nx',
      `ss1099-${container.slice(0, 12)}.json`,
    );
    mkdirSync(path.dirname(output), { recursive: true });
    writeFileSync(
      output,
      JSON.stringify(
        {
          container,
          database,
          site,
          warehouseCode: `SS1099-${site}`,
          ownerUrl: url('postgres'),
          applicationUrl: url('app_user'),
          workerUrl: url('orca_worker_app'),
        },
        null,
        2,
      ) + '\n',
      { mode: 0o600, flag: 'wx' },
    );
    retained = true;
    console.log(`Fresh DRAFT ready. Local connection manifest: ${output}`);
    console.log(
      `Dispose only this container after rehearsal: docker rm -f ${container}`,
    );
  } else {
    execFileSync(
      process.execPath,
      [
        path.join(root, 'node_modules/nx/dist/bin/nx.js'),
        'run',
        'inventory:integration',
        `--testPathPatterns=${rehearse ? 'rice-rehearsal' : 'rice-demo'}.integration`,
        '--skipNxCache',
      ],
      {
        cwd: root,
        stdio: 'inherit',
        windowsHide: true,
        env: {
          ...process.env,
          ORCA_DISPOSABLE_DB: '1',
          SS1099_CONTAINER: container,
          SS1099_SITE: site,
          SS1099_OWNER_URL: url('postgres'),
          SS1099_APP_URL: url('app_user'),
          SS1100_REHEARSE: rehearse ? '1' : '0',
          NX_LOAD_DOT_ENV_FILES: 'false',
          DATABASE_URL: url('app_user'),
          DIRECT_DATABASE_URL: url('postgres'),
          WORKER_DATABASE_URL: url('orca_worker_app'),
          NX_DAEMON: 'false',
          NX_ISOLATE_PLUGINS: 'false',
        },
      },
    );
  }
} catch (error) {
  // Do not print process arguments, environment or connection strings on failure.
  console.error(
    error instanceof Error && error.message.startsWith('SS1099.')
      ? error.message
      : 'SS1099.VERIFICATION_FAILED (see test output above)',
  );
  process.exitCode = 1;
} finally {
  stop();
}
