import { PrismaClient } from '@prisma/client';

export const CARRIERS_SEED_DATA = [
  {
    code: 'GHTK',
    name: 'Giao Hàng Tiết Kiệm',
    logoUrl: 'https://smartchain-assets.s3.amazonaws.com/carriers/ghtk.svg',
    isActive: true,
  },
  {
    code: 'GHN',
    name: 'Giao Hàng Nhanh',
    logoUrl: 'https://smartchain-assets.s3.amazonaws.com/carriers/ghn.svg',
    isActive: true,
  },
  {
    code: 'VIETTEL_POST',
    name: 'Viettel Post',
    logoUrl:
      'https://smartchain-assets.s3.amazonaws.com/carriers/viettelpost.svg',
    isActive: true,
  },
  {
    code: 'JT_EXPRESS',
    name: 'J&T Express',
    logoUrl:
      'https://smartchain-assets.s3.amazonaws.com/carriers/jtexpress.svg',
    isActive: true,
  },
] as const;

export async function seedCarriers(prisma: PrismaClient): Promise<void> {
  console.log('🌱 Seeding carriers...');
  for (const carrier of CARRIERS_SEED_DATA) {
    await prisma.carrier.upsert({
      where: { code: carrier.code },
      update: {
        name: carrier.name,
        logoUrl: carrier.logoUrl,
        isActive: carrier.isActive,
        deletedAt: null,
      },
      create: {
        code: carrier.code,
        name: carrier.name,
        logoUrl: carrier.logoUrl,
        isActive: carrier.isActive,
      },
    });
    console.log(`  ✅ Carrier ready: ${carrier.code} (${carrier.name})`);
  }
  console.log('🎉 Carriers seeding completed!');
}

if (require.main === module) {
  const prisma = new PrismaClient();
  seedCarriers(prisma)
    .catch((error: unknown) => {
      console.error('❌ Error seeding carriers:', error);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
