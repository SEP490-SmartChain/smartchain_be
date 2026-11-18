import 'reflect-metadata';

import { PrismaClient } from '@prisma/client';

/**
 * Writes carrier_zones for every origin → destination pair of the 34 provinces (2025 boundaries), so
 * any platform warehouse can be rated and sampled without extra setup. Zone codes follow how each
 * carrier prices:
 *   - GHTK, from Hà Nội or TP.HCM (public Express list, effective 01/12/2025):
 *     NOI_TINH, CUNG_MIEN (nội miền), LIEN_MIEN_GAN, LIEN_MIEN_XA, DAC_BIET (HN ↔ HCM, HN/HCM → Đà Nẵng).
 *   - GHTK from other provinces, GHN and Viettel Post: NOI_TINH, CUNG_MIEN, KHAC_MIEN.
 * Assumptions to revisit when a carrier contract says otherwise: Bắc Trung Bộ (Thanh Hoá → Hà Tĩnh)
 * counts as miền Trung; Lâm Đồng counts as miền Trung; "miền Nam trước TP.HCM" is Đồng Nai and
 * "miền Bắc trước Hà Nội" is Ninh Bình. GHTK ETA days come from its published schedule (not the API,
 * whose delivery lookups are not public); GHN and Viettel ETA days are zone defaults that carrier APIs override.
 *
 * Default is a dry run; pass --apply to replace the zones of the listed carriers in one transaction.
 * Uses DIRECT_DATABASE_URL because this is an operator script, never a request path.
 */
type Region = 'NORTH' | 'CENTRAL' | 'SOUTH';

const REGION: Readonly<Record<string, Region>> = {
  '01': 'NORTH',
  '04': 'NORTH',
  '08': 'NORTH',
  '11': 'NORTH',
  '12': 'NORTH',
  '14': 'NORTH',
  '15': 'NORTH',
  '19': 'NORTH',
  '20': 'NORTH',
  '22': 'NORTH',
  '24': 'NORTH',
  '25': 'NORTH',
  '31': 'NORTH',
  '33': 'NORTH',
  '37': 'NORTH',
  '38': 'CENTRAL',
  '40': 'CENTRAL',
  '42': 'CENTRAL',
  '44': 'CENTRAL',
  '46': 'CENTRAL',
  '48': 'CENTRAL',
  '51': 'CENTRAL',
  '52': 'CENTRAL',
  '56': 'CENTRAL',
  '66': 'CENTRAL',
  '68': 'CENTRAL',
  '75': 'SOUTH',
  '79': 'SOUTH',
  '80': 'SOUTH',
  '82': 'SOUTH',
  '86': 'SOUTH',
  '91': 'SOUTH',
  '92': 'SOUTH',
  '96': 'SOUTH',
};
const HANOI = '01';
const HCMC = '79';
const DANANG = '48';
/** Provinces of the other region that GHTK prices as "liên miền gần" from each hub. */
const NEAR_OTHER_REGION: Readonly<Record<string, readonly string[]>> = {
  [HANOI]: ['75'],
  [HCMC]: ['37'],
};
const CARRIERS = ['GHN', 'GHTK', 'VIETTEL_POST'] as const;

interface Zone {
  zone: string;
  etaDays: number;
}

function genericZone(from: string, to: string): Zone {
  if (from === to) return { zone: 'NOI_TINH', etaDays: 1 };
  const a = REGION[from]!;
  const b = REGION[to]!;
  if (a === b) return { zone: 'CUNG_MIEN', etaDays: 2 };
  const far =
    (a === 'NORTH' && b === 'SOUTH') || (a === 'SOUTH' && b === 'NORTH');
  return { zone: 'KHAC_MIEN', etaDays: far ? 4 : 3 };
}

/**
 * GHTK days follow the published Chuẩn (road) schedule, counted from pickup. Ranges use the upper
 * bound because eta_days is an integer: Đặc biệt 3–4 → 4, Liên miền 3–5 → 5, Nội miền 24h → 1,
 * Nội tỉnh 6h → 1.
 */
const GHTK_ETA_DAYS = {
  NOI_TINH: 1,
  CUNG_MIEN: 1,
  DAC_BIET: 4,
  LIEN_MIEN_GAN: 5,
  LIEN_MIEN_XA: 5,
} as const;

/** GHTK Express zones from its two hubs; other origins use the GHTK generic zones below. */
function ghtkZone(from: string, to: string): Zone {
  if (from !== HANOI && from !== HCMC) return ghtkGenericZone(from, to);
  const other = from === HANOI ? HCMC : HANOI;
  if (from === to) return zone('NOI_TINH', GHTK_ETA_DAYS.NOI_TINH);
  if (to === other || to === DANANG)
    return zone('DAC_BIET', GHTK_ETA_DAYS.DAC_BIET);
  if (REGION[from] === REGION[to])
    return zone('CUNG_MIEN', GHTK_ETA_DAYS.CUNG_MIEN);
  if (REGION[to] === 'CENTRAL' || NEAR_OTHER_REGION[from]!.includes(to))
    return zone('LIEN_MIEN_GAN', GHTK_ETA_DAYS.LIEN_MIEN_GAN);
  return zone('LIEN_MIEN_XA', GHTK_ETA_DAYS.LIEN_MIEN_XA);
}

/** GHTK from other provinces: nội miền 24–48h → 2, liên miền 3–5 → 5 (published schedule). */
function ghtkGenericZone(from: string, to: string): Zone {
  if (from === to) return zone('NOI_TINH', GHTK_ETA_DAYS.NOI_TINH);
  const a = REGION[from]!;
  const b = REGION[to]!;
  if (a === b) return zone('CUNG_MIEN', 2);
  return zone('KHAC_MIEN', GHTK_ETA_DAYS.LIEN_MIEN_XA);
}

function zone(name: string, etaDays: number): Zone {
  return { zone: name, etaDays };
}

async function main(): Promise<void> {
  if ((process.env['NODE_ENV'] ?? 'development') === 'production')
    throw new Error('SEED.PRODUCTION_REFUSED');
  const url = process.env['DIRECT_DATABASE_URL'];
  if (!url) throw new Error('SEED.DIRECT_DATABASE_URL_REQUIRED');
  const apply = process.argv.includes('--apply');

  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    const provinces = await prisma.adminDivision.findMany({
      where: { type: 'PROVINCE' },
      select: { code: true },
    });
    const known = new Set(provinces.map((row) => row.code));
    const missing = Object.keys(REGION).filter((code) => !known.has(code));
    const unmapped = [...known].filter((code) => !REGION[code]);
    if (missing.length || unmapped.length)
      throw new Error(
        `SEED.PROVINCE_MISMATCH missing=${missing.join(',')} unmapped=${unmapped.join(',')}`,
      );
    const carriers = await prisma.carrier.findMany({
      where: { code: { in: [...CARRIERS] }, deletedAt: null },
      select: { id: true, code: true },
    });
    const codes = Object.keys(REGION).sort();
    const rows = carriers.flatMap((carrier) =>
      codes.flatMap((from) =>
        codes.map((to) => ({
          carrierId: carrier.id,
          fromProvince: from,
          toProvince: to,
          ...(carrier.code === 'GHTK'
            ? ghtkZone(from, to)
            : genericZone(from, to)),
        })),
      ),
    );
    const summary = Object.fromEntries(
      carriers.map((carrier) => {
        const fromHanoi = rows.filter(
          (row) => row.carrierId === carrier.id && row.fromProvince === HANOI,
        );
        const byZone: Record<string, string[]> = {};
        for (const row of fromHanoi)
          (byZone[row.zone] ??= []).push(row.toProvince);
        return [carrier.code, byZone];
      }),
    );
    console.log(
      JSON.stringify(
        {
          mode: apply ? 'APPLY' : 'DRY_RUN',
          carriers: carriers.map((carrier) => carrier.code),
          rows: rows.length,
          fromHanoi: summary,
        },
        null,
        2,
      ),
    );
    if (!apply) return;
    await prisma.$transaction(async (tx) => {
      await tx.carrierZone.deleteMany({
        where: { carrierId: { in: carriers.map((carrier) => carrier.id) } },
      });
      await tx.carrierZone.createMany({ data: rows });
    });
    console.log(JSON.stringify({ applied: true, rows: rows.length }));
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
