import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { PrismaClient } from '@prisma/client';
import { config } from 'dotenv';

config({
  path: fileURLToPath(new URL('../.env', import.meta.url)),
  quiet: true,
});
const snapshot = JSON.parse(
  await readFile(
    new URL('./data/vietnam-admin-divisions.json', import.meta.url),
    'utf8',
  ),
);
const divisions = snapshot.divisions;
const digest = createHash('sha256')
  .update(JSON.stringify(divisions))
  .digest('hex');
if (digest !== snapshot.divisionsSha256 || !Array.isArray(divisions))
  throw new Error('Address snapshot checksum mismatch.');
const provinces = divisions.filter((row) => row.type === 'PROVINCE');
const wards = divisions.filter((row) => row.type === 'WARD');
const codes = new Set(provinces.map((row) => row.code));
if (
  provinces.length !== 34 ||
  wards.length !== 3321 ||
  new Set(divisions.map((row) => row.code)).size !== divisions.length ||
  divisions.some(
    (row) =>
      typeof row.name !== 'string' ||
      !row.name.trim() ||
      (row.type === 'PROVINCE'
        ? !/^\d{2}$/.test(row.code) || row.parentCode !== null
        : row.type !== 'WARD' ||
          !/^\d{5}$/.test(row.code) ||
          !codes.has(row.parentCode)),
  )
) {
  throw new Error('Incomplete or invalid official address hierarchy.');
}
const url = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
if (!url) throw new Error('Configure the local project database URL.');
const target = new URL(url);
if (
  !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
  process.env.NODE_ENV === 'production'
) {
  throw new Error(
    'This bootstrap only supports a local non-production database.',
  );
}
const db = new PrismaClient({ datasources: { db: { url } } });
const normalize = (name) =>
  name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
try {
  await db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('orca.admin-divisions.bootstrap', 0))`;
      const existing = await tx.adminDivision.findMany({
        select: { code: true, type: true, parentCode: true, name: true },
      });
      const current = new Map(existing.map((row) => [row.code, row]));
      const conflicts = divisions.filter(
        (row) =>
          current.has(row.code) &&
          (current.get(row.code).type !== row.type ||
            current.get(row.code).parentCode !== row.parentCode),
      );
      if (conflicts.length)
        throw new Error(
          `Existing codes have incompatible hierarchy: ${conflicts.map((row) => row.code).join(', ')}. Review before importing.`,
        );
      const missing = divisions
        .filter((row) => !current.has(row.code))
        .map((row) => ({ ...row, nameNormalized: normalize(row.name) }));
      const renamed = divisions.filter(
        (row) =>
          current.has(row.code) && current.get(row.code).name !== row.name,
      );
      console.log(
        JSON.stringify({
          database: target.pathname.slice(1),
          source: snapshot.source,
          retrievedAt: snapshot.retrievedAt,
          provinces: provinces.length,
          wards: wards.length,
          insert: missing.length,
          rename: renamed.length,
          mode: process.argv.includes('--apply') ? 'apply' : 'dry-run',
        }),
      );
      if (!process.argv.includes('--apply')) return;
      for (const type of ['PROVINCE', 'WARD']) {
        const records = missing.filter((row) => row.type === type);
        if (records.length)
          await tx.adminDivision.createMany({ data: records });
      }
      for (const row of renamed)
        await tx.adminDivision.update({
          where: { code: row.code },
          data: { name: row.name, nameNormalized: normalize(row.name) },
        });
      console.log(
        JSON.stringify({
          imported: missing.length,
          renamed: renamed.length,
          total: await tx.adminDivision.count(),
        }),
      );
    },
    { timeout: 60000 },
  );
} catch (error) {
  // Database connection errors can contain credentials. Only print a safe classification.
  console.error(
    error instanceof Error &&
      !('code' in error) &&
      !error.message.includes('prisma')
      ? error.message
      : 'Address bootstrap failed. Check database connectivity and migration privileges.',
  );
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
