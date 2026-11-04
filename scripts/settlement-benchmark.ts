/**
 * SS-1294 / NFR-11 benchmark helper for carrier settlement files.
 *
 *   npm run ops:build
 *   node dist/scripts/settlement-benchmark.cjs generate <file.csv> [rows=1000000] [invalidEvery=0]
 *   node dist/scripts/settlement-benchmark.cjs ingest <file.csv>
 *   node dist/scripts/settlement-benchmark.cjs pipeline <file.csv>
 *
 * `generate` streams a synthetic CSV v1 file to disk (no real carrier or seller data).
 * `ingest` replays the worker's read path on that file: 1 MB byte ranges, 1,000-row chunks,
 * row validation, freight/COD classification and the JSON payload sent to PostgreSQL. It reports
 * elapsed time and peak RSS for this in-process stage only; PostgreSQL writes and object-storage
 * latency must be measured separately on the documented environment before claiming NFR-11.
 * `pipeline` runs the real SettlementIngestService (Prisma, worker role, one transaction per chunk,
 * byte-range reads through the storage port) against a disposable database named by
 * BENCH_OWNER_URL / BENCH_WORKER_URL (loopback only). The file is served from local disk, so
 * object-storage network latency is still excluded.
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { once } from 'node:events';

import { PrismaClient } from '@prisma/client';

import { PrismaService } from '@orca/db';

import {
  SETTLEMENT_CHUNK_ROWS,
  SETTLEMENT_CSV_V1_HEADER,
  SETTLEMENT_RANGE_BYTES,
  buildInvalidSettlementRecord,
  buildSettlementRecord,
  readSettlementChunk,
  SettlementIngestService,
} from '@orca/reconciliation';
import { SettlementFileStorage } from '@orca/shared';

const BENCH_BATCH_ID = '00009910-0000-4000-8000-000000000001';
const BENCH_UPLOADER_ID = '00009910-0000-4000-8000-000000000002';

/** Serves the generated file from disk through the same port the worker uses for S3. */
class DiskSettlementFileStorage extends SettlementFileStorage {
  constructor(private readonly path: string) {
    super();
  }
  override async put(): Promise<void> {
    throw new Error('The benchmark never uploads.');
  }
  override async getRange(
    _key: string,
    startByte: number,
    maxBytes: number,
  ): Promise<Uint8Array> {
    const handle = await open(this.path, 'r');
    try {
      const buffer = Buffer.alloc(maxBytes);
      const { bytesRead } = await handle.read(buffer, 0, maxBytes, startByte);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  }
}

function loopbackUrl(name: string): string {
  const value = process.env[name];
  if (
    !value ||
    !/^postgresql:\/\/[^@]+@(127\.0\.0\.1|localhost):\d+\//.test(value)
  )
    throw new Error(`${name} must be a loopback disposable PostgreSQL URL`);
  return value;
}

async function pipeline(path: string): Promise<void> {
  const ownerUrl = loopbackUrl('BENCH_OWNER_URL');
  const workerUrl = loopbackUrl('BENCH_WORKER_URL');
  const { size } = await stat(path);
  const handle = await open(path, 'r');
  const head = Buffer.alloc(Math.min(size, 4096));
  await handle.read(head, 0, head.length, 0);
  await handle.close();
  const headerEnd = head.indexOf(0x0a);
  // Data rows = newline-terminated lines after the header (generate always ends with a newline).
  let rows = -1;
  for await (const chunk of createReadStream(path))
    for (const byte of chunk as Buffer) if (byte === 0x0a) rows++;
  const owner = new PrismaClient({ datasources: { db: { url: ownerUrl } } });
  // The batch is created directly by the owner: the upload path is not part of this measurement.
  await owner.$executeRawUnsafe(
    `INSERT INTO platform_users(id,email,password_hash,full_name,updated_at)
     VALUES('${BENCH_UPLOADER_ID}','bench-uploader@example.test','synthetic-benchmark-hash','Benchmark uploader',now())
     ON CONFLICT (id) DO NOTHING`,
  );
  await owner.$executeRawUnsafe(
    `INSERT INTO reconciliation_batches(id,carrier_id,file_path,file_name,total_rows,processed_rows,status,ownership_scope,
      uploaded_by_platform_user_id,file_checksum,checkpoint_row,checkpoint_byte,file_bytes,file_ready,updated_at)
     SELECT '${BENCH_BATCH_ID}',id,'reconciliation-settlements/${BENCH_BATCH_ID}.csv','bench.csv',${rows},0,'PROCESSING','PLATFORM',
      '${BENCH_UPLOADER_ID}',repeat('e',64),0,${headerEnd + 1},${size},true,now() FROM carriers WHERE code='GHN'
     ON CONFLICT (id) DO NOTHING`,
  );
  // Only the worker's own Prisma engine may be loaded while measuring memory.
  await owner.$disconnect();
  const prisma = new PrismaService({
    datasources: { db: { url: workerUrl } },
  });
  await prisma.$connect();
  const service = new SettlementIngestService(
    prisma,
    { get: (key: string) => process.env[key] } as never,
    new DiskSettlementFileStorage(path),
  );
  const baselineRss = process.memoryUsage().rss;
  const started = process.hrtime.bigint();
  let peakRss = baselineRss;
  let peakHeap = process.memoryUsage().heapUsed;
  let chunks = 0;
  while (await service.processNextChunk()) {
    chunks++;
    const usage = process.memoryUsage();
    peakRss = Math.max(peakRss, usage.rss);
    peakHeap = Math.max(peakHeap, usage.heapUsed);
  }
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  await prisma.$disconnect();
  const verify = new PrismaClient({ datasources: { db: { url: ownerUrl } } });
  const stored = await verify.$queryRawUnsafe<{ n: bigint; invalid: bigint }[]>(
    `SELECT count(*) AS n, count(*) FILTER (WHERE match_status='INVALID') AS invalid
     FROM reconciliation_records WHERE batch_id='${BENCH_BATCH_ID}'`,
  );
  await verify.$disconnect();
  process.stdout.write(
    `${JSON.stringify(
      {
        stage:
          'end-to-end worker: range read + validate + lookup + classify + orca_recon_store_chunk per transaction',
        rows,
        storedRows: Number(stored[0]?.n ?? 0),
        invalidRows: Number(stored[0]?.invalid ?? 0),
        chunks,
        fileBytes: size,
        elapsedMs: Math.round(elapsedMs),
        rowsPerSecond: Math.round((rows / elapsedMs) * 1000),
        baselineRssMb: Math.round(baselineRss / 1024 / 1024),
        peakRssMb: Math.round(peakRss / 1024 / 1024),
        peakHeapMb: Math.round(peakHeap / 1024 / 1024),
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
      },
      null,
      2,
    )}\n`,
  );
}

async function generate(
  path: string,
  rows: number,
  invalidEvery: number,
): Promise<void> {
  const out = createWriteStream(path);
  out.write(`${SETTLEMENT_CSV_V1_HEADER}\n`);
  for (let i = 1; i <= rows; i++) {
    const line =
      invalidEvery > 0 && i % invalidEvery === 0
        ? `1,bench,GHN-${i},LOST,0,0,0,0\n`
        : i % 10 === 0
          ? `1,bench,GHN-${i},RETURNED,0,19000,15000,-34000\n`
          : `1,bench,GHN-${i},DELIVERED,230000,19000,0,211000\n`;
    if (!out.write(line)) await once(out, 'drain');
  }
  out.end();
  await once(out, 'finish');
}

async function ingest(path: string): Promise<void> {
  const { size } = await stat(path);
  const handle = await open(path, 'r');
  const headerBytes = Buffer.alloc(Math.min(size, 4096));
  await handle.read(headerBytes, 0, headerBytes.length, 0);
  const headerEnd = headerBytes.indexOf(0x0a);
  if (
    headerEnd < 0 ||
    headerBytes.subarray(0, headerEnd).toString('utf8').replace(/\r$/, '') !==
      SETTLEMENT_CSV_V1_HEADER
  )
    throw new Error('Unsupported settlement header');
  const started = process.hrtime.bigint();
  let peakRss = process.memoryUsage().rss;
  let offset = headerEnd + 1;
  let rowNumber = 1;
  let invalid = 0;
  let payloadBytes = 0;
  const buffer = Buffer.alloc(SETTLEMENT_RANGE_BYTES);
  while (offset < size) {
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    const range = buffer.subarray(0, bytesRead);
    const chunk = readSettlementChunk(
      range,
      rowNumber,
      SETTLEMENT_CHUNK_ROWS,
      offset + bytesRead >= size,
    );
    if (chunk.consumedBytes === 0)
      throw new Error(`Unreadable row at byte ${offset}`);
    const records = chunk.lines.map((line) => {
      if (!line.ok) {
        invalid++;
        return buildInvalidSettlementRecord(line);
      }
      return buildSettlementRecord(
        line.row,
        {
          shipmentId: '00000000-0000-4000-8000-000000000001',
          tenantId: '00000000-0000-4000-8000-000000000002',
          expectedCodVnd: line.row.status === 'DELIVERED' ? '230000' : '0',
          expectedPurchaseFeeVnd:
            line.row.status === 'DELIVERED' ? '19000' : '34000',
          chargeableWeightG: 500,
          matches: 1,
        },
        '500',
      );
    });
    payloadBytes += JSON.stringify(records).length;
    rowNumber += chunk.lines.length;
    offset += chunk.consumedBytes;
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  }
  await handle.close();
  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
  process.stdout.write(
    `${JSON.stringify(
      {
        stage:
          'in-process read/validate/classify (excludes PostgreSQL and object storage)',
        rows: rowNumber - 1,
        invalidRows: invalid,
        fileBytes: size,
        elapsedMs: Math.round(elapsedMs),
        rowsPerSecond: Math.round(((rowNumber - 1) / elapsedMs) * 1000),
        peakRssMb: Math.round(peakRss / 1024 / 1024),
        payloadMb: Math.round(payloadBytes / 1024 / 1024),
        node: process.version,
        platform: `${process.platform}-${process.arch}`,
      },
      null,
      2,
    )}\n`,
  );
}

async function main(): Promise<void> {
  const [mode, path, rowsArg, invalidArg] = process.argv.slice(2);
  if (
    !path ||
    (mode !== 'generate' && mode !== 'ingest' && mode !== 'pipeline')
  ) {
    process.stderr.write(
      'Usage: settlement-benchmark generate <file> [rows] [invalidEvery] | ingest <file> | pipeline <file>\n',
    );
    process.exitCode = 2;
    return;
  }
  if (mode === 'generate') {
    const rows = Number(rowsArg ?? 1_000_000);
    const invalidEvery = Number(invalidArg ?? 0);
    if (
      !Number.isSafeInteger(rows) ||
      rows < 1 ||
      !Number.isSafeInteger(invalidEvery)
    )
      throw new Error('rows and invalidEvery must be integers');
    await generate(path, rows, invalidEvery);
    return;
  }
  if (mode === 'pipeline') {
    await pipeline(path);
    return;
  }
  await ingest(path);
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
