import { defineConfig } from 'tsdown';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  entry: [join(here, 'src/main.ts')],
  format: ['cjs'],
  platform: 'node',
  target: 'node22',
  outDir: join(here, '../../dist/apps/mock3pl'),
  tsconfig: join(here, 'tsconfig.app.json'),
  copy: [
    {
      from: join(here, 'src/assets/fonts'),
      to: join(here, '../../dist/apps/mock3pl/assets'),
      flatten: true,
    },
  ],
  sourcemap: true,
  clean: true,
  deps: {
    neverBundle: [
      '@nestjs/swagger',
      'class-validator',
      'class-transformer',
      'axios',
      'ioredis',
    ],
  },
  dts: false,
});
