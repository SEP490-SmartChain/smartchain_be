const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const url = new URL(process.env.BOOKING_GUARD_TEST_DATABASE_URL);
if (
  !['localhost', '127.0.0.1'].includes(url.hostname) ||
  !/^\/orca_booking_guard_[a-z0-9_]+$/.test(url.pathname)
)
  throw Error('Disposable booking-guard database required');
const migrations = path.resolve(__dirname, '../prisma/migrations');
const baseline = fs.readFileSync(
  path.join(migrations, '20261002090200_orca_integrity/migration.sql'),
  'utf8',
);
const guard = baseline.slice(
  baseline.indexOf('CREATE FUNCTION orca_booking_guard()'),
  baseline.indexOf('CREATE FUNCTION orca_payout_allocation_guard()'),
);
const fulfillment = randomUUID(),
  warehouse = randomUUID(),
  account = randomUUID();
const cases = [
  { status: 'PACKED_AWAITING_LABEL', allowed: true },
  { status: 'PACKED', allowed: true },
  { status: 'LABEL_VERIFYING', allowed: true },
  { status: 'LABEL_CREATED', allowed: true },
  { status: 'PICKED', allowed: false },
  { status: 'PACKED_AWAITING_LABEL', packed: false, allowed: false },
  { status: 'PACKED_AWAITING_LABEL', verified: false, allowed: false },
  { status: 'PACKED_AWAITING_LABEL', missing: true, allowed: false },
  { status: 'PACKED_AWAITING_LABEL', noAccount: true, allowed: false },
  { status: 'PACKED_AWAITING_LABEL', foreignWarehouse: true, allowed: false },
];
const sql = [
  'CREATE TABLE fulfillment_orders(id uuid PRIMARY KEY,warehouse_id uuid,status text); CREATE TABLE packing_records(fulfillment_order_id uuid,packed_at timestamptz,content_verified_at timestamptz); CREATE TABLE shipments(id uuid PRIMARY KEY,fulfillment_order_id uuid,warehouse_id uuid,carrier_account_id uuid,direction text);',
  guard,
  process.argv.includes('--baseline')
    ? ''
    : fs.readFileSync(
        path.join(
          migrations,
          '20261026120000_booking_packed_waiting_label/migration.sql',
        ),
        'utf8',
      ),
  `INSERT INTO fulfillment_orders VALUES('${fulfillment}','${warehouse}','PACKED'); INSERT INTO packing_records VALUES('${fulfillment}',now(),now());`,
];
for (const item of cases) {
  sql.push(`BEGIN; UPDATE fulfillment_orders SET status='${item.status}';`);
  sql.push(
    item.missing
      ? 'DELETE FROM packing_records;'
      : `UPDATE packing_records SET packed_at=${item.packed === false ? 'NULL' : 'now()'},content_verified_at=${item.verified === false ? 'NULL' : 'now()'};`,
  );
  sql.push(`DO $test$ BEGIN
    INSERT INTO shipments VALUES('${randomUUID()}','${fulfillment}','${item.foreignWarehouse ? randomUUID() : warehouse}',${item.noAccount ? 'NULL' : `'${account}'`},'OUTBOUND');
    ${item.allowed ? '' : "RAISE EXCEPTION 'Expected check_violation';"}
    EXCEPTION WHEN check_violation THEN ${item.allowed ? 'RAISE;' : 'NULL;'} END $test$; ROLLBACK;`);
}
const result = spawnSync(
  'docker',
  [
    'exec',
    '-i',
    'orca-local-postgres-1',
    'psql',
    '-X',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    decodeURIComponent(url.username),
    '-d',
    url.pathname.slice(1),
  ],
  { input: sql.join('\n'), encoding: 'utf8', windowsHide: true },
);
if (result.status !== 0) {
  console.error(result.stderr);
  process.exitCode = 1;
} else console.log(JSON.stringify({ status: 'PASS', cases: cases.length }));
