import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { availableParallelism, freemem, loadavg, totalmem } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const SAMPLE_INTERVAL_MS = 5_000;
const MAX_SAMPLES = 540;
const BYTES_PER_MIB = 1024 ** 2;

const SESSION_SUMMARY_SQL = `
SELECT coalesce(jsonb_agg(to_jsonb(summary)), '[]'::jsonb)
FROM (
  SELECT state, wait_event_type, wait_event,
    count(*) AS sessions,
    count(*) FILTER (WHERE wait_event_type = 'Lock'
      AND cardinality(pg_blocking_pids(pid)) > 0) AS blocked_sessions,
    floor(max(extract(epoch FROM (now() - xact_start))) * 1000) AS oldest_transaction_ms
  FROM pg_stat_activity
  WHERE datname = current_database()
    AND backend_type = 'client backend'
    AND pid <> pg_backend_pid()
  GROUP BY state, wait_event_type, wait_event
  ORDER BY blocked_sessions DESC, oldest_transaction_ms DESC NULLS LAST
  LIMIT 20
) AS summary`;

function pressure(resource) {
  try {
    const text = readFileSync(`/proc/pressure/${resource}`, 'utf8');
    const average = (kind) => {
      const value = text.match(
        new RegExp(`^${kind} avg10=([0-9.]+)`, 'm'),
      )?.[1];
      return value === undefined ? null : Number(value);
    };
    return { someAvg10: average('some'), fullAvg10: average('full') };
  } catch {
    // Linux pressure metrics are optional on ubuntu-latest runners.
    return null;
  }
}

function runnerSummary() {
  return {
    availableCpus: availableParallelism(),
    loadAverage1m: loadavg()[0],
    freeMemoryMiB: Math.round(freemem() / BYTES_PER_MIB),
    totalMemoryMiB: Math.round(totalmem() / BYTES_PER_MIB),
    pressure: {
      cpu: pressure('cpu'),
      memory: pressure('memory'),
      io: pressure('io'),
    },
  };
}

async function postgresSummary(container, signal) {
  try {
    const { stdout } = await execFileAsync(
      'docker',
      [
        'exec',
        '--env',
        'PGOPTIONS=-c statement_timeout=1500 -c default_transaction_read_only=on',
        container,
        'psql',
        '-XwqAt',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        'orca',
        '-d',
        'orca_test',
        '-c',
        SESSION_SUMMARY_SQL,
      ],
      { encoding: 'utf8', timeout: 2_500, maxBuffer: 32_768, signal },
    );
    return JSON.parse(stdout);
  } catch {
    // Docker/psql errors can include raw command text. Report only availability.
    return null;
  }
}

const container = process.env.POSTGRES_CONTAINER ?? '';
if (
  process.env.ORCA_DISPOSABLE_DB !== '1' ||
  !/^[a-f0-9]{12,64}$/.test(container)
) {
  console.log(
    '[inventory diagnostics] Disposable PostgreSQL service unavailable.',
  );
} else {
  const controller = new AbortController();
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => controller.abort());
  }

  const { signal } = controller;
  for (let sample = 0; sample < MAX_SAMPLES && !signal.aborted; sample++) {
    const postgres = await postgresSummary(container, signal);
    if (signal.aborted) break;
    console.log(
      '[inventory diagnostics] ' +
        JSON.stringify({
          at: new Date().toISOString(),
          runner: runnerSummary(),
          postgres,
        }),
    );
    if (sample + 1 === MAX_SAMPLES) break;
    try {
      await delay(SAMPLE_INTERVAL_MS, undefined, { signal });
    } catch (error) {
      if (error.name !== 'AbortError') throw error;
    }
  }
}
