import { defineConfig } from 'tsdown';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  entry: [join(here, 'src/main.ts')],
  format: ['cjs'],
  platform: 'node',
  target: 'node22',
  outDir: join(here, '../../dist/apps/worker'),
  tsconfig: join(here, 'tsconfig.app.json'),
  sourcemap: true,
  clean: true,
  copy: [
    {
      from: join(
        here,
        '../../packages/billing/src/lib/domain/assets/payout-fonts',
      ),
      to: join(here, '../../dist/apps/worker/assets'),
    },
  ],
  // Keep Prisma beside its generated client and platform-specific native engine.
  deps: {
    neverBundle: [
      /^@prisma\/client(?:\/|$)/,
      /^\.prisma\/client(?:\/|$)/,
      /^argon2(?:\/|$)/,
    ],
  },
  dts: false,
});
