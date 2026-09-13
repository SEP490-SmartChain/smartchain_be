import { PrismaClient } from '@prisma/client';

export async function seedRoles(prisma: PrismaClient) {
  console.log('🌱 Seeding roles...');

  // Seed system roles based on Actor spec
  const roles = [
    {
      code: 'SUPER_ADMIN',
      name: 'Super Admin',
      description:
        'The platform operator representing SmartChain. Responsible for managing global configurations.',
    },
    {
      code: 'TENANT_ADMIN',
      name: 'Tenant Admin',
      description:
        'The business owner or operations manager of a specific tenant (customer).',
    },
    {
      code: 'LOGISTICS_DISPATCHER',
      name: 'Logistics Dispatcher',
      description:
        'The primary daily user responsible for monitoring the order flow and handling stuck orders.',
    },
    {
      code: 'FINANCE_ACCOUNTANT',
      name: 'Finance Accountant',
      description:
        'The user responsible for reconciling shipping costs and COD flows.',
    },
  ];

  for (const roleData of roles) {
    const role = await prisma.role.upsert({
      where: { code: roleData.code },
      update: {},
      create: roleData,
    });
    console.log('✅ Created/Updated role:', role.code);
  }

  console.log('🎉 Roles seeding completed!');
}

// Allow running directly if executed independently
if (require.main === module) {
  const prisma = new PrismaClient();
  seedRoles(prisma)
    .catch((e) => {
      console.error('❌ Error seeding roles:', e);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
