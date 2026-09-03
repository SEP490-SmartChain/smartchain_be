import { PrismaClient } from '@prisma/client';
import { seedRoles } from './seed-roles';

const prisma = new PrismaClient();

async function main() {
  console.log('🚀 Starting database seeding...');

  await seedRoles(prisma);

  // Call other seed files here in the future
  // await seedUsers(prisma);
  // await seedSettings(prisma);

  console.log('✅ All seeds completed successfully!');
}

main()
  .catch((e) => {
    console.error('❌ Error during seeding:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
