import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { AdminDivisionType, PrismaClient } from '@prisma/client';

import { normalizeVietnameseName } from '@smartchain/catalog';

/**
 * Imports the two-level (province → ward) catalogue from the pinned dataset in
 * scripts/data (thanglequoc/vietnamese-provinces-database v5.2.0, MIT).
 * Default is a dry run; pass --apply to write. Never deletes or re-parents existing rows.
 */
interface SourceWard {
  Code: string;
  FullName: string;
  ProvinceCode: string;
}
interface SourceProvince {
  Code: string;
  FullName: string;
  Wards: SourceWard[];
}
interface Row {
  code: string;
  name: string;
  type: AdminDivisionType;
  parentCode: string | null;
}

function validate(data: unknown): SourceProvince[] {
  if (!Array.isArray(data) || data.length === 0)
    throw new Error('DATASET: expected a non-empty province array');
  const seen = new Set<string>();
  for (const p of data as SourceProvince[]) {
    if (!p?.Code || !p.FullName?.trim() || !Array.isArray(p.Wards))
      throw new Error(`DATASET: malformed province ${String(p?.Code)}`);
    if (seen.has(p.Code)) throw new Error(`DATASET: duplicate ${p.Code}`);
    seen.add(p.Code);
    for (const w of p.Wards) {
      if (!w?.Code || !w.FullName?.trim())
        throw new Error(`DATASET: malformed ward in ${p.Code}`);
      if (w.ProvinceCode !== p.Code)
        throw new Error(`DATASET: ward ${w.Code} not in province ${p.Code}`);
      if (seen.has(w.Code)) throw new Error(`DATASET: duplicate ${w.Code}`);
      seen.add(w.Code);
    }
  }
  return data as SourceProvince[];
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const path = resolve('scripts/data/vietnam-divisions-v5.2.0.json');
  const raw = await readFile(path);
  const provinces = validate(JSON.parse(raw.toString('utf8')));
  const rows: Row[] = [
    ...provinces.map((p) => ({
      code: p.Code,
      name: p.FullName.trim(),
      type: AdminDivisionType.PROVINCE,
      parentCode: null,
    })),
    ...provinces.flatMap((p) =>
      p.Wards.map((w) => ({
        code: w.Code,
        name: w.FullName.trim(),
        type: AdminDivisionType.WARD,
        parentCode: p.Code,
      })),
    ),
  ];
  console.log(
    JSON.stringify({
      source: 'thanglequoc/vietnamese-provinces-database@v5.2.0',
      sha256: createHash('sha256').update(raw).digest('hex'),
      provinces: provinces.length,
      wards: rows.length - provinces.length,
      mode: apply ? 'APPLY' : 'DRY_RUN',
    }),
  );
  const prisma = new PrismaClient();
  try {
    const existing = await prisma.adminDivision.findMany({
      select: { code: true, type: true, parentCode: true, name: true },
    });
    const byCode = new Map(existing.map((e) => [e.code, e]));
    const conflicts = rows.filter((r) => {
      const e = byCode.get(r.code);
      return e && (e.type !== r.type || e.parentCode !== r.parentCode);
    });
    if (conflicts.length) {
      console.error(
        JSON.stringify({
          code: 'SEED.CONFLICT',
          count: conflicts.length,
          sample: conflicts.slice(0, 10).map((c) => c.code),
        }),
      );
      process.exitCode = 2;
      return;
    }
    const insert = rows.filter((r) => !byCode.has(r.code));
    const rename = rows.filter((r) => {
      const e = byCode.get(r.code);
      return e && e.name !== r.name;
    });
    console.log(
      JSON.stringify({
        inserted: insert.length,
        renamed: rename.length,
        unchanged: rows.length - insert.length - rename.length,
        conflicts: 0,
      }),
    );
    if (!apply) return;
    // Provinces before wards so the parent FK exists; one transaction, all-or-nothing.
    await prisma.$transaction(
      async (tx) => {
        for (const r of [...insert, ...rename])
          await tx.adminDivision.upsert({
            where: { code: r.code },
            create: { ...r, nameNormalized: normalizeVietnameseName(r.name) },
            update: {
              name: r.name,
              nameNormalized: normalizeVietnameseName(r.name),
            },
          });
      },
      { timeout: 120_000 },
    );
    console.log(JSON.stringify({ applied: true }));
  } finally {
    await prisma.$disconnect();
  }
}
void main().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      success: false,
      message: error instanceof Error ? error.message : 'SEED.FAILED',
    }),
  );
  process.exitCode = 1;
});
