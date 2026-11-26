import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export interface PutawayTestDatabase {
  readonly ownerUrl: string;
  readonly appUrl: string;
  readonly workerUrl: string;
  stop(): void;
}

// The recovery worker discovers every receipt. Its integration suite must not
// sweep fixtures left by unrelated suites in the shared CI PostgreSQL database.
export async function startPutawayTestDatabase(): Promise<PutawayTestDatabase> {
  if (process.env['ORCA_DISPOSABLE_DB'] !== '1')
    throw new Error('Disposable putaway PostgreSQL requires explicit opt-in.');
  const root = path.resolve(__dirname, '../../../../..');
  const docker = (args: readonly string[], input?: string): string =>
    execFileSync('docker', [...args], {
      input,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    }).trim();
  let container: string | undefined;
  const stop = (): void => {
    if (container) {
      docker(['rm', '--force', container]);
      container = undefined;
    }
  };
  try {
    container = docker([
      'run',
      '--detach',
      '--memory=768m',
      '--memory-swap=768m',
      '--cpus=1',
      '--publish',
      '127.0.0.1::5432',
      '--env',
      'POSTGRES_DB=orca_test',
      '--env',
      'POSTGRES_PASSWORD=putaway-test-only',
      'postgres:15-alpine',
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
          'orca_test',
        ]);
        ready = true;
        break;
      } catch {
        await delay(1000);
      }
    }
    if (!ready) throw new Error('Disposable putaway PostgreSQL did not start.');
    const sql = (text: string): void => {
      if (!container) throw new Error('Disposable PostgreSQL is not running.');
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
          'orca_test',
          '-v',
          'ON_ERROR_STOP=1',
        ],
        text,
      );
    };
    sql(
      "CREATE ROLE app_user NOLOGIN NOSUPERUSER NOBYPASSRLS; CREATE ROLE orca_app LOGIN PASSWORD 'putaway-test-only' NOSUPERUSER NOBYPASSRLS;",
    );
    const migrations = path.join(root, 'packages/db/prisma/migrations');
    // Replay unchanged SQL in one session, preserving each migration's transactions.
    sql(
      readdirSync(migrations)
        .sort()
        .filter((migration) => /^\d{14}_/.test(migration))
        .map(
          (migration) =>
            `\\echo Applying ${migration}\n${readFileSync(path.join(migrations, migration, 'migration.sql'), 'utf8')}`,
        )
        .join('\n'),
    );
    sql(
      readFileSync(path.join(root, 'scripts/sql/00-rls-bootstrap.sql'), 'utf8'),
    );
    sql(
      "GRANT CONNECT ON DATABASE orca_test TO orca_app; GRANT USAGE ON SCHEMA public TO orca_app; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO orca_app; GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO orca_app; ALTER ROLE orca_worker_app LOGIN PASSWORD 'putaway-test-only' NOSUPERUSER NOBYPASSRLS;",
    );
    // Mirror the CI grant for this restricted role's putaway_tasks update policy.
    sql(
      'GRANT EXECUTE ON FUNCTION public.orca_putback_actor(uuid,uuid,uuid) TO orca_app;',
    );
    const port = docker(['port', container, '5432/tcp']).match(
      /^127\.0\.0\.1:(\d+)$/,
    )?.[1];
    if (!port)
      throw new Error('Disposable PostgreSQL must bind loopback only.');
    const url = (role: string): string =>
      `postgresql://${role}:putaway-test-only@127.0.0.1:${port}/orca_test`;
    return {
      ownerUrl: url('postgres'),
      appUrl: url('orca_app'),
      workerUrl: url('orca_worker_app'),
      stop,
    };
  } catch (error) {
    stop();
    throw error;
  }
}
