import { defineConfig } from 'tsdown';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  entry: [
    'seed-packed-order-fixture.ts',
    'replay-pending-webhooks.ts',
    'seed-admin-divisions.ts',
    'seed-carrier-zones.ts',
    'settlement-benchmark.ts',
  ].map((file) => fileURLToPath(new URL(file, import.meta.url))),
  outDir: fileURLToPath(new URL('../dist/scripts', import.meta.url)),
  tsconfig: fileURLToPath(new URL('tsconfig.ops.json', import.meta.url)),
  format: ['cjs'],
  platform: 'node',
  target: 'node22',
  dts: false,
  sourcemap: true,
  deps: {
    neverBundle: [
      /^@prisma\/client(?:\/|$)/,
      /^\.prisma\/client(?:\/|$)/,
      /^(?:@nestjs|bullmq|ioredis|rxjs|reflect-metadata)(?:\/|$)/,
    ],
  },
});
