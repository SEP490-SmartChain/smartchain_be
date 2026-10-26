import { defineConfig } from 'tsdown';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// Resolve paths relative to this config file (it is loaded as an ES module,
// so __dirname is unavailable).
const here = dirname(fileURLToPath(import.meta.url));

// Builds the NestJS API with the oxc toolchain (rolldown + the oxc transformer).
// tsdown reads tsconfig.app.json, so experimentalDecorators + emitDecoratorMetadata
// (required for Nest DI and route reflection) are honored by the oxc transform.
export default defineConfig({
  entry: [join(here, 'src/main.ts')],
  // CommonJS output keeps parity with the previous webpack build and Nest's defaults.
  format: ['cjs'],
  platform: 'node',
  target: 'node22',
  outDir: join(here, '../../dist/apps/api'),
  tsconfig: join(here, 'tsconfig.app.json'),
  sourcemap: true,
  clean: true,
  copy: [
    {
      from: join(
        here,
        '../../packages/billing/src/lib/domain/assets/payout-fonts',
      ),
      to: join(here, '../../dist/apps/api/assets'),
    },
  ],
  // Prisma must resolve its generated client and native engine from node_modules.
  deps: {
    neverBundle: [/^@prisma\/client(?:\/|$)/, /^\.prisma\/client(?:\/|$)/],
  },
  // Runtime packages declared in apps/api/package.json stay external. Pino
  // transports spawn worker files from their package directory, so they must
  // not be folded into the single server artifact.
  dts: false,
});
